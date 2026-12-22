import { rememberOwnBenchmark } from "@/hooks/use-own-benchmark-store";
import { decodeToMono16k } from "@/lib/audio";
import { shareBenchmark, type Sharing } from "@/lib/benchmark/share-runs";
import { workloadFor, type StandardWork } from "@/lib/benchmark/workloads";
import {
  generate,
  loadSpecFor,
  preload,
  run,
  subscribeUse,
  webgpuAdapter,
  type GenerationStats,
  type GpuAdapter,
  type InferenceStats,
  type JobReport,
  type Run,
  type RunInput,
} from "@/lib/browser-models";
import { recordedGpu, TRANSFORMERS_VERSION } from "@/lib/browser-models/run-record";
import { ForgeError } from "@/lib/forge-error";
import { stoppable } from "@/lib/lifetime";
import type { Model } from "@/lib/types";

/**
 * "Benchmark on my device": the fixed work of a workload, run on this machine,
 * and one record of the whole.
 *
 * Its jobs go through the same worker queue as everything else, so a job that
 * was already there finishes first. Nothing may come between them: when the app
 * asks for anything else meanwhile, the benchmark gives way and measures nothing.
 * A tab in the background does too, because browsers slow it down.
 */

export type Step = { kind: "load" } | { kind: "warm-up" | "measured"; run: number; of: number };

export type Interruption = "hidden" | "other-job";

/** The benchmark stopped itself, because its numbers would not have been this model's speed. */
export class BenchmarkInterrupted extends Error {
  readonly by: Interruption;
  constructor(by: Interruption) {
    super(`benchmark interrupted: ${by}`);
    this.name = "BenchmarkInterrupted";
    this.by = by;
  }
}

export type Measured = Omit<GenerationStats, "promptTokens" | "newTokens"> | InferenceStats;

export interface BenchmarkResult {
  measured: Measured;
  device: JobReport["spec"]["device"];
  gpu: GpuAdapter | null;
  sharing: Promise<Sharing>;
}

type WorkedStats = NonNullable<Extract<JobReport["outcome"], { result: "worked" }>["stats"]>;
type RunOf<K extends WorkedStats["kind"]> = Extract<WorkedStats, { kind: K }>;

function median<T extends number | null>(values: T[]): T {
  // One run without a speed leaves the whole without one.
  const missing = values.find((value) => value === null);
  return missing === undefined ? values.toSorted((a, b) => a! - b!)[(values.length - 1) / 2] : missing;
}

/**
 * The median of each number, over an odd count of runs, so every one is a value
 * that was measured. They can come from different runs and still agree with each
 * other as one run's must: the prefill is part of the time to first token in
 * every run, so its median is no longer than that one's.
 */
export function medianRun(runs: WorkedStats[]): WorkedStats {
  const [first] = runs;
  if (first.kind === "inference") {
    return { ...first, inferenceMs: median((runs as RunOf<"inference">[]).map((run) => run.inferenceMs)) };
  }
  if (first.kind === "load") throw new Error("A load measures no run.");
  const replies = runs as RunOf<"generation">[];
  return {
    ...first,
    ttftMs: median(replies.map((run) => run.ttftMs)),
    prefillTokensPerSecond: median(replies.map((run) => run.prefillTokensPerSecond)),
    decodeTokensPerSecond: median(replies.map((run) => run.decodeTokensPerSecond)),
  };
}

async function fileOf(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal }).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new ForgeError("network", String(error));
  });
  if (!response.ok) throw new ForgeError("network", `HTTP ${response.status} for ${url}`);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The work as one call that repeats it. Files are fetched and decoded here, before anything is timed. */
async function prepare(model: Model, work: StandardWork, signal: AbortSignal): Promise<(o: Run) => Promise<unknown>> {
  const spec = loadSpecFor(model);
  if (work.workload === "chat-v1") {
    const { prompt, newTokens } = work;
    return (o) => generate(spec, [{ role: "user", content: prompt }], { ...o, onToken: () => {}, exactNewTokens: newTokens });
  }
  const { image, audio, ...rest } = work.input;
  const input: RunInput = { ...rest };
  if (image) input.image = await fileOf(image, signal);
  if (audio) input.audioSamples = await decodeToMono16k(await fileOf(audio, signal));
  return (o) => run(spec, input, o);
}

function untilVisible(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = () => {
      if (document.hidden && !signal.aborted) return;
      document.removeEventListener("visibilitychange", settle);
      signal.removeEventListener("abort", settle);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    };
    document.addEventListener("visibilitychange", settle);
    signal.addEventListener("abort", settle);
    settle();
  });
}

/**
 * Rejects with the signal's reason when it was cancelled, with BenchmarkInterrupted
 * when it had to give way, and with the model's own failure. Only that last one
 * leaves a record.
 */
export async function runBenchmark(
  model: Model,
  { signal: owner, onStep, onProgress }: { signal: AbortSignal; onStep(step: Step): void; onProgress(text: string): void }
): Promise<BenchmarkResult> {
  const work = workloadFor(model.task);
  if (!work) throw new Error(`${model.task} has no standard run.`);
  const { signal, stop } = stoppable(owner);
  const stopIfHidden = () => {
    if (document.hidden) stop(new BenchmarkInterrupted("hidden"));
  };
  const unsubscribe = subscribeUse(() => stop(new BenchmarkInterrupted("other-job")));

  let last: JobReport | null = null;
  const job = async (start: (o: Run) => Promise<unknown>, step: Step): Promise<WorkedStats> => {
    signal.throwIfAborted();
    onStep(step);
    last = null;
    await start({ signal, onProgress, origin: { kind: "standard", workload: work.workload }, onEnd: (report) => (last = report) });
    const { outcome } = last as unknown as JobReport;
    if (outcome.result !== "worked" || !outcome.stats) throw new ForgeError("unknown", "The model produced nothing to measure.");
    return outcome.stats;
  };

  try {
    const repeat = await prepare(model, work, signal);
    const { load } = await job((o) => preload(loadSpecFor(model), o), { kind: "load" });
    // A download can take minutes, and leaving the tab meanwhile distorts nothing that is measured.
    await untilVisible(signal);
    document.addEventListener("visibilitychange", stopIfHidden);
    for (let n = 1; n <= work.warmUps; n++) await job(repeat, { kind: "warm-up", run: n, of: work.warmUps });
    const runs: WorkedStats[] = [];
    for (let n = 1; n <= work.measured; n++) runs.push(await job(repeat, { kind: "measured", run: n, of: work.measured }));
    const gpu = await webgpuAdapter();
    signal.throwIfAborted();

    const measured = medianRun(runs);
    const report: JobReport = { ...(last as unknown as JobReport), outcome: { result: "worked", stats: { ...measured, load } } };
    const speed = measured.kind === "generation" ? measured.decodeTokensPerSecond : measured.kind === "inference" ? measured.inferenceMs : null;
    const { modelId, task, dtype, device } = report.spec;
    if (speed) rememberOwnBenchmark({ modelId, task, dtype, device, gpu: recordedGpu(gpu), transformers: TRANSFORMERS_VERSION, workload: work.workload }, speed);
    return { measured: measured as Measured, device, gpu, sharing: shareBenchmark(report) };
  } catch (error) {
    const report = last as JobReport | null;
    if (!signal.aborted && report?.outcome.result === "failed") void shareBenchmark(report);
    throw error;
  } finally {
    unsubscribe();
    document.removeEventListener("visibilitychange", stopIfHidden);
  }
}
