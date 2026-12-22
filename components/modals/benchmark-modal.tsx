"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { closeBenchmarkOffer } from "@/hooks/use-benchmark-offer-store";
import { useModal } from "@/hooks/use-modal-store";
import { useModelPerfStore } from "@/hooks/use-model-perf-store";
import { useRunSharing } from "@/hooks/use-run-sharing-store";
import { BenchmarkInterrupted, runBenchmark, type BenchmarkResult, type Interruption, type Step } from "@/lib/benchmark/standard-run";
import { estimateMs, workloadFor, type StandardWork } from "@/lib/benchmark/workloads";
import { webgpuAdapter, type GpuAdapter } from "@/lib/browser-models";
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
      <DialogContent>{type === "benchmark" && model && <Benchmark key={model.id} model={model} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

type View =
  | { at: "offer" }
  | { at: "running"; step: Step; detail: string | null }
  | { at: "result"; result: BenchmarkResult; gpu: GpuAdapter | null }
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
    async (signal) => {
      const result = await runBenchmark(model, {
        signal,
        onStep: (step) => setView({ at: "running", step, detail: null }),
        onProgress: (detail) => setView((now) => (now.at === "running" ? { ...now, detail } : now)),
      });
      return { result, gpu: await webgpuAdapter() };
    },
    {
      onResult: ({ result, gpu }) => setView({ at: "result", result, gpu }),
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

      {view.at === "offer" && <Plan model={model} work={work} />}
      {view.at === "running" && <Progress step={view.step} detail={view.detail} work={work} />}
      {view.at === "result" && <Result {...view} work={work} />}
      {view.at === "stopped" && (
        <p ref={takeFocus} tabIndex={-1} className="outline-none">
          {view.why}
        </p>
      )}

      <DialogFooter>
        {view.at === "running" ? (
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        ) : view.at === "result" ? (
          // No "Run again" here: a ranking takes five records, and one person shouldn't be led to supply them.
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
  const estimate = estimateMs(work, perf);

  return (
    <div className="flex flex-col gap-2">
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
        {status === "on" || status === "unanswered"
          ? "The result is shared with the community benchmark: the model, its speed, your GPU family, browser engine and operating system family. No identifier."
          : "The result is not shared. It stays on this device."}
      </p>
    </div>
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
    <div className="flex flex-col gap-2">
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
    </div>
  );
}

const duration = (ms: number) => (ms < 1_000 ? `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`);
const speed = (perSecond: number | null) => (perSecond === null ? "Not measured" : `${perSecond < 10 ? perSecond.toFixed(1) : Math.round(perSecond)} tokens per second`);

function deviceName(device: BenchmarkResult["device"], gpu: GpuAdapter | null): string {
  if (device === "wasm") return "the CPU, because WebGPU couldn't run this model";
  const name = [gpu?.vendor, gpu?.architecture].filter(Boolean).join(" ");
  return name ? `${name} GPUs` : "GPUs your browser doesn't name";
}

function Result({ result: { measured, device, shared }, gpu, work }: { result: BenchmarkResult; gpu: GpuAdapter | null; work: StandardWork }) {
  const rows =
    measured.kind === "inference"
      ? [["One run", duration(measured.inferenceMs)]]
      : [
          ["First token after", duration(measured.ttftMs)],
          ["Reads", speed(measured.prefillTokensPerSecond)],
          ["Writes", speed(measured.decodeTokensPerSecond)],
        ];

  return (
    <div className="flex flex-col gap-3">
      <p ref={takeFocus} tabIndex={-1} className="font-medium outline-none">
        Median of {work.measured} runs on {sampleOf(work)}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border bg-card p-3">
        {rows.map(([name, value]) => (
          <React.Fragment key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="text-right font-medium tabular-nums">{value}</dd>
          </React.Fragment>
        ))}
        <dt className="text-muted-foreground">Device group</dt>
        <dd className="text-right font-medium">{deviceName(device, gpu)}</dd>
      </dl>
      <p role="status" className="text-muted-foreground">
        <React.Suspense fallback="Sharing the result…">
          <Shared shared={shared} />
        </React.Suspense>
      </p>
    </div>
  );
}

function Shared({ shared }: { shared: Promise<boolean> }) {
  const status = useRunSharing();
  if (React.use(shared)) return "Shared with the community benchmark.";
  if (status === "off") return "Not shared, because sharing is turned off.";
  if (status === "refused-by-browser") return "Not shared, because your browser sends the Global Privacy Control signal.";
  if (status === "unavailable") return "Not shared. It stays on this device.";
  return "Not shared: the community benchmark didn't take it.";
}
