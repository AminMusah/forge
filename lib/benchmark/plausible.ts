import { isJobFailure } from "@/lib/benchmark/failures";
import { CHAT_PROMPT_TOKENS, CHAT_V1, type Workload } from "@/lib/benchmark/workloads";
import { DTYPES, TRANSFORMERS_VERSION, type RunRecord } from "@/lib/browser-models/run-record";
import { dtypePlan, taskSpec } from "@/lib/tasks";

/**
 * Anyone can post a record, so the numbers have to be ones a browser can
 * produce. The limits sit far outside real hardware: they catch made-up and
 * broken values, not fast or slow machines. A record past one is refused, never
 * corrected, because a clamped value would count as a measurement nobody made.
 */
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const LIMITS = {
  /** 2 GB of weights at 1 Mbit/s takes about 4.5 hours. */
  downloadMs: 6 * 60 * MINUTE,
  /** From disk, or creating sessions: seconds on a desktop, minutes on a phone short of memory. */
  cachedLoadMs: 30 * MINUTE,
  /** One run: an hour-long recording on the CPU is the slowest thing Forge can be asked. */
  runMs: 60 * MINUTE,
  /** No model answers faster than this, its pre- and post-processing included. A clock coarsened to 100 ms also reads 0. */
  minRunMs: 0.5,
  /** A 135M-parameter model on the fastest desktop GPUs stays in the hundreds. */
  decodeTokensPerSecond: 2_000,
  /** Prompts are processed in one batch, so this is far higher than decoding. */
  prefillTokensPerSecond: 100_000,
  /** Slower than a token per 100 s, a reply would pass runMs anyway. */
  minTokensPerSecond: 0.01,
  /** The longest context of a model that fits in a browser. */
  promptTokens: 131_072,
  /** The worker stops a reply at 512. */
  newTokens: 4_096,
};
/** The parts are sums and differences of the same clock readings, so only rounding separates them. */
const ROUNDING_MS = 1;

type Worked = Extract<RunRecord["outcome"], { result: "worked" }>;
type Generation = Extract<Worked["work"], { kind: "generation" }>;

const within = (value: number, min: number, max: number) => value >= min && value <= max;
const sameDtype = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function loadProblem({ load }: Worked): string | null {
  if (load.source === "memory") return null;
  if (load.ms > (load.source === "download" ? LIMITS.downloadMs : LIMITS.cachedLoadMs)) return "the load took too long";
  if (load.phases && Math.abs(load.phases.filesMs + load.phases.sessionMs - load.ms) > ROUNDING_MS) return "the load's parts don't add up";
  if (load.phases && load.phases.sessionMs > LIMITS.cachedLoadMs) return "the sessions took too long";
  return null;
}

function generationProblem({ promptTokens, newTokens, ttftMs, prefillTokensPerSecond, decodeTokensPerSecond }: Generation): string | null {
  if (promptTokens > LIMITS.promptTokens || newTokens > LIMITS.newTokens) return "too many tokens";
  if (!within(ttftMs, LIMITS.minRunMs, LIMITS.runMs)) return "the time to the first token is out of range";
  if (prefillTokensPerSecond !== null) {
    if (!within(prefillTokensPerSecond, LIMITS.minTokensPerSecond, LIMITS.prefillTokensPerSecond)) return "the prefill speed is out of range";
    if ((promptTokens / prefillTokensPerSecond) * SECOND > ttftMs + ROUNDING_MS) return "the prefill took longer than the first token";
  }
  if (decodeTokensPerSecond !== null) {
    if (newTokens === 1) return "one token has no decode speed";
    if (!within(decodeTokensPerSecond, LIMITS.minTokensPerSecond, LIMITS.decodeTokensPerSecond)) return "the decode speed is out of range";
    if (((newTokens - 1) / decodeTokensPerSecond) * SECOND > LIMITS.runMs) return "the reply took too long";
  }
  return null;
}

function standardProblem(workload: Workload, surface: string | null, { work }: Partial<Worked>): string | null {
  if (surface !== (workload === "chat-v1" ? "chat" : "playground")) return "the workload is for another kind of task";
  if (!work) return null;
  if (work.kind === "load") return "a standard run measures more than a load";
  if (work.firstRun) return "a standard run leaves its warm-up out";
  if (work.kind !== "generation") return null;
  if (work.newTokens !== CHAT_V1.newTokens) return `a standard reply is exactly ${CHAT_V1.newTokens} tokens`;
  if (!within(work.promptTokens, CHAT_PROMPT_TOKENS.min, CHAT_PROMPT_TOKENS.max)) return "that isn't the standard prompt's length";
  if (work.decodeTokensPerSecond === null || work.prefillTokensPerSecond === null) return "a standard reply has both speeds";
  return null;
}

/** Why no browser running this Forge can have measured `record`, or null when one could. */
export function implausible(record: RunRecord): string | null {
  const { task, dtype, device, gpu, engine, os, origin, outcome } = record;
  const { surface } = taskSpec(task);
  if (!surface) return "Forge doesn't run that task";
  // Newer versions replace older ones on the page, so an invented one would hide everything measured.
  if (record.transformers !== TRANSFORMERS_VERSION) return `this Forge runs transformers.js ${TRANSFORMERS_VERSION}`;
  if (!DTYPES.some((one) => sameDtype(dtypePlan(task, one), dtype))) return "Forge doesn't load that task with those quantizations";
  if (os === "ios" && engine !== "webkit") return "every browser on iOS is WebKit";

  if (origin.kind === "standard") {
    const problem = standardProblem(origin.workload, surface, outcome.result === "worked" ? outcome : {});
    if (problem) return problem;
  }
  if (outcome.result === "stopped") return null;
  if (outcome.result === "failed") {
    if (!isJobFailure(outcome.code)) return "a browser job doesn't fail that way";
    if (outcome.code === "output-contract" && outcome.phase !== "run") return "only a run has an output";
    return null;
  }

  if (device === "webgpu" && !gpu) return "a WebGPU run has an adapter";
  const { load, work } = outcome;
  if (origin.kind === "use" && load.source !== "memory" && work.kind !== "load" && !work.firstRun) return "a run right after its load is the model's first";
  if (work.kind !== "load" && (work.kind === "generation") !== (surface === "chat")) return "that isn't what the task measures";
  if (work.kind === "inference" && !within(work.inferenceMs, LIMITS.minRunMs, LIMITS.runMs)) return "the inference time is out of range";
  return loadProblem(outcome) ?? (work.kind === "generation" ? generationProblem(work) : null);
}
