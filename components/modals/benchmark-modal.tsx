"use client";

import * as React from "react";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { closeBenchmarkOffer } from "@/hooks/use-benchmark-offer-store";
import { useModal } from "@/hooks/use-modal-store";
import { useModelPerfStore } from "@/hooks/use-model-perf-store";
import { useBenchmarkSharedToday, useRunSharing } from "@/hooks/use-run-sharing-store";
import { duration, rate } from "@/lib/benchmark/format";
import { gpuName } from "@/lib/benchmark/gpu-group";
import type { Sharing } from "@/lib/benchmark/share-runs";
import { BenchmarkInterrupted, runBenchmark, type BenchmarkResult, type Interruption, type Step } from "@/lib/benchmark/standard-run";
import { estimateMs, workloadFor, type StandardWork } from "@/lib/benchmark/workloads";
import { isLocalModel } from "@/lib/browser-models";
import { useLatestRun } from "@/lib/lifetime";
import type { Model } from "@/lib/types";

/** The benchmark lives as long as this dialog: closing it cancels, and nothing is recorded. */
export function BenchmarkModal() {
  const { type, data, isOpen, onClose } = useModal();
  const { model } = data;

  return (
    <Dialog
      open={isOpen && type === "benchmark"}
      onOpenChange={(open) => !open && onClose()}
      // A stray click beside the dialog would throw away a minute of work.
      disablePointerDismissal
    >
      <DialogContent className="max-h-[85vh] grid-rows-[auto_1fr_auto] overflow-hidden">
        {type === "benchmark" && model && <Benchmark key={model.id} model={model} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

type View =
  | { at: "offer" }
  | { at: "running"; step: Step; detail: string | null }
  | { at: "result"; result: BenchmarkResult }
  | { at: "stopped"; why: string };

const INTERRUPTED: Record<Interruption, string> = {
  hidden: "This tab went to the background, where browsers slow it down, so the numbers would have been wrong. Nothing was recorded.",
  "other-job": "Another model job started in this tab, so the benchmark made way for it. Nothing was recorded.",
};

/** The button that had the focus is gone when a view changes, so the new view takes it. */
const takeFocus = (element: HTMLElement | null) => element?.focus();

function Benchmark({ model, onClose }: { model: Model; onClose: () => void }) {
  const [view, setView] = React.useState<View>({ at: "offer" });
  const work = workloadFor(model.task);

  const { start, stop } = useLatestRun(
    (signal) =>
      runBenchmark(model, {
        signal,
        onStep: (step) => setView({ at: "running", step, detail: null }),
        onProgress: (detail) => setView((now) => (now.at === "running" ? { ...now, detail } : now)),
      }),
    {
      onResult: (result) => setView({ at: "result", result }),
      onError: (error) =>
        setView({ at: "stopped", why: error instanceof BenchmarkInterrupted ? INTERRUPTED[error.by] : error instanceof Error ? error.message : String(error) }),
    }
  );

  if (!work) return null;

  const begin = () => {
    closeBenchmarkOffer(model.id);
    setView({ at: "running", step: { kind: "load" }, detail: null });
    start();
  };
  const cancel = () => {
    stop();
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Benchmark on my device</DialogTitle>
        <DialogDescription>{model.name}</DialogDescription>
      </DialogHeader>

      {/* On a short screen this scrolls and the buttons stay. */}
      <div className="min-w-0 overflow-y-auto">
        {view.at === "offer" && <Plan model={model} work={work} />}
        {view.at === "running" && <Progress step={view.step} detail={view.detail} work={work} />}
        {view.at === "result" && <Result result={view.result} work={work} kept={isLocalModel(model.id) ? "this model is only on this device" : model.revision && "this model came from a shared link"} />}
        {view.at === "stopped" && (
          // A runtime's error can hold a path or a name too long for any line.
          <p ref={takeFocus} tabIndex={-1} className="wrap-anywhere outline-none">
            {view.why}
          </p>
        )}
      </div>

      <DialogFooter>
        {view.at === "running" ? (
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        ) : view.at === "result" ? (
          // No "Run again" here: a rank should come from more than one person, so nobody is led to supply it alone.
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              {view.at === "offer" ? "Not now" : "Done"}
            </Button>
            <Button onClick={begin}>{view.at === "offer" ? "Start" : "Try again"}</Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function sampleOf(work: StandardWork): string {
  if (work.workload === "chat-v1") return "a fixed story";
  if (work.input.image) return "a sample photo";
  return work.input.audio ? "a short sample recording" : "a sample text";
}

function inWords(ms: number): string {
  if (ms < 10_000) return "a few seconds";
  if (ms <= 50_000) return `about ${Math.ceil(ms / 10_000) * 10} seconds`;
  const minutes = Math.ceil(ms / 60_000);
  return minutes <= 1 ? "about a minute" : `about ${minutes} minutes`;
}

function Plan({ model, work }: { model: Model; work: StandardWork }) {
  const perf = useModelPerfStore((s) => s.stats[model.id]);
  const status = useRunSharing();
  const sharedToday = useBenchmarkSharedToday(model.id);
  const estimate = estimateMs(work, perf);

  return (
    <Stack gap="xs">
      <p>
        Forge runs the model on {sampleOf(work)} once to warm up, then {work.measured} more times
        {work.workload === "chat-v1" && `, writing ${work.newTokens} tokens each time`}. You get the median.
      </p>
      <p>
        {estimate.from === "this device"
          ? `Going by its last run here, that takes ${inWords(estimate.ms)}.`
          : `On a laptop with integrated graphics that takes ${inWords(estimate.ms)}, plus the time to load the model.`}{" "}
        Keep this tab in front until it is done.
      </p>
      <p className="text-muted-foreground">
        {isLocalModel(model.id) || model.revision || (status !== "on" && status !== "unanswered")
          ? "The result is not shared. It stays on this device."
          : sharedToday
            ? "This browser already shared a benchmark of this model in the last 24 hours, so this result stays on this device."
            : "The result is shared with the community benchmark: the model, its speed, your GPU family, browser engine and operating system family. No identifier."}
      </p>
    </Stack>
  );
}

/**
 * Nothing in here may move. The page is drawn by the GPU being measured, and one
 * small animation over the blurred page cut the measured speed by half.
 */
function Progress({ step, detail, work }: { step: Step; detail: string | null; work: StandardWork }) {
  const total = 1 + work.warmUps + work.measured;
  const done = step.kind === "load" ? 0 : step.kind === "warm-up" ? step.run : work.warmUps + step.run;
  const label = step.kind === "load" ? "Getting the model ready" : step.kind === "warm-up" ? "Warming up" : `Measured run ${step.run} of ${step.of}`;

  return (
    <Stack gap="xs">
      <div className="flex items-center gap-2">
        <p role="status" ref={takeFocus} tabIndex={-1} className="font-medium outline-none">
          {label}
        </p>
        <span className="ml-auto text-muted-foreground">
          Step {done + 1} of {total}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Benchmark progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full origin-left bg-primary" style={{ transform: `scaleX(${done / total})` }} />
      </div>
      {/* Not announced: a download reports every percent. */}
      <p className="text-muted-foreground">{(step.kind === "load" && detail) || "Keep this tab in front. Cancel records nothing."}</p>
    </Stack>
  );
}

const speed = (perSecond: number | null) => (perSecond === null ? "Not measured" : `${rate(perSecond)} tokens per second`);

function Result({ result: { measured, device, gpu, sharing }, work, kept }: { result: BenchmarkResult; work: StandardWork; kept?: string }) {
  const rows =
    measured.kind === "inference"
      ? [["One run", duration(measured.inferenceMs)]]
      : [
          ["First token after", duration(measured.ttftMs)],
          ["Reads", speed(measured.prefillTokensPerSecond)],
          ["Writes", speed(measured.decodeTokensPerSecond)],
        ];

  return (
    <Stack gap="sm">
      <p ref={takeFocus} tabIndex={-1} className="font-medium outline-none">
        Median of {work.measured} runs on {sampleOf(work)}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-stack-xs rounded-lg border bg-card p-stack-sm">
        {rows.map(([name, value]) => (
          <React.Fragment key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="text-right font-medium tabular-nums">{value}</dd>
          </React.Fragment>
        ))}
        <dt className="text-muted-foreground">Device group</dt>
        <dd className="text-right font-medium">{device === "wasm" ? "the CPU, because WebGPU couldn't run this model" : gpuName(gpu)}</dd>
      </dl>
      <p role="status" className="text-muted-foreground">
        <React.Suspense fallback="Sharing the result…">
          {kept ? `Not shared, because ${kept}.` : <SharingLine sharing={sharing} />}
        </React.Suspense>
      </p>
    </Stack>
  );
}

function SharingLine({ sharing }: { sharing: Promise<Sharing> }) {
  const status = useRunSharing();
  const outcome = React.use(sharing);
  if (outcome === "shared") return "Shared with the community benchmark.";
  if (outcome === "shared-today") return "Not shared, because this browser already shared a benchmark of this model in the last 24 hours.";
  if (status === "off") return "Not shared, because sharing is turned off.";
  if (status === "refused-by-browser") return "Not shared, because your browser sends the Global Privacy Control signal.";
  if (status === "unavailable") return "Not shared. It stays on this device.";
  return "Not shared: the community benchmark didn't take it.";
}
