import type { Infer, ObjectType } from "convex/values";

import { countsAgainstModel } from "@/lib/benchmark/failures";
import type { RunRecord } from "@/lib/browser-models/run-record";

import type { tallyFields, Workload } from "./schema";

/**
 * Values counted in buckets whose bounds grow by RATIO, sorted. A median can't
 * be updated from a running median, and keeping every value grows forever. A
 * bucket's middle is within 2% of any value in it, so the median is too. The
 * same values give the same sketch in any order, two sketches add up, and
 * plausible values span at most about 420 buckets.
 */
export type Sketch = Infer<(typeof tallyFields)["speed"]>;
const RATIO = 1.04;

function sketchOf(value: number | null): Sketch {
  return value === null ? [] : [{ bucket: Math.ceil(Math.log(value) / Math.log(RATIO)), count: 1 }];
}

function mergeSketches(a: Sketch, b: Sketch): Sketch {
  const counts = new Map(a.map(({ bucket, count }) => [bucket, count]));
  for (const { bucket, count } of b) counts.set(bucket, (counts.get(bucket) ?? 0) + count);
  return [...counts].map(([bucket, count]) => ({ bucket, count })).sort((x, y) => x.bucket - y.bucket);
}

export const countOf = (sketch: Sketch) => sketch.reduce((sum, { count }) => sum + count, 0);

export function medianOf(sketch: Sketch): number | null {
  const total = countOf(sketch);
  if (total === 0) return null;
  const valueAt = (rank: number) => {
    let seen = 0;
    const { bucket } = sketch.find(({ count }) => (seen += count) > rank)!;
    return (2 * RATIO ** bucket) / (RATIO + 1);
  };
  return (valueAt(Math.floor((total - 1) / 2)) + valueAt(Math.floor(total / 2))) / 2;
}

export type Tally = ObjectType<typeof tallyFields>;

const NOTHING: Tally = { loads: 0, loadFailures: 0, runs: 0, runFailures: 0, speed: [], ttftMs: [], prefillTokensPerSecond: [] };

/** What one record adds. A stopped run, or one that failed for another reason than its model, adds nothing, and a warm model wasn't loaded. */
export function tallyOf({ origin, outcome }: RunRecord): Tally {
  if (outcome.result === "stopped") return NOTHING;
  if (outcome.result === "failed") {
    if (!countsAgainstModel(outcome.code)) return NOTHING;
    return outcome.phase === "load" ? { ...NOTHING, loads: 1, loadFailures: 1 } : { ...NOTHING, runs: 1, runFailures: 1 };
  }
  const { load, work } = outcome;
  const loads = load.source === "memory" ? 0 : 1;
  if (work.kind === "load") return { ...NOTHING, loads };
  // WebGPU compiles its shaders on the first run, so its speed isn't the model's.
  if (work.firstRun) return { ...NOTHING, loads, runs: 1 };
  if (work.kind === "inference") return { ...NOTHING, loads, runs: 1, speed: sketchOf(work.inferenceMs) };
  const standard = origin.kind === "standard";
  return {
    ...NOTHING,
    loads,
    runs: 1,
    speed: sketchOf(work.decodeTokensPerSecond),
    ttftMs: sketchOf(standard ? work.ttftMs : null),
    prefillTokensPerSecond: sketchOf(standard ? work.prefillTokensPerSecond : null),
  };
}

export function mergeTallies(a: Tally, b: Tally): Tally {
  return {
    loads: a.loads + b.loads,
    loadFailures: a.loadFailures + b.loadFailures,
    runs: a.runs + b.runs,
    runFailures: a.runFailures + b.runFailures,
    speed: mergeSketches(a.speed, b.speed),
    ttftMs: mergeSketches(a.ttftMs, b.ttftMs),
    prefillTokensPerSecond: mergeSketches(a.prefillTokensPerSecond, b.prefillTokensPerSecond),
  };
}

export const volumeOf = (tally: Tally) => tally.loads + tally.runs;

/** "intel/gen-12lp". A name the browser withheld is "?", and no adapter at all is "none". */
export function gpuGroup(gpu: RunRecord["gpu"]): string {
  return gpu ? `${gpu.vendor ?? "?"}/${gpu.architecture ?? "?"}` : "none";
}

/** What a record is summed with. `device` keeps a model's CPU speed out of its speed on the GPU. */
export function groupOf(record: RunRecord) {
  const { modelId, task, dtype, device, gpu, engine, os, transformers, origin } = record;
  const workload: Workload | null = origin.kind === "standard" ? origin.workload : null;
  return { modelId, task, dtype, device, gpuGroup: gpuGroup(gpu), engine, os, transformers, workload };
}

export const dtypeKey = (dtype: RunRecord["dtype"]) =>
  typeof dtype === "string" ? dtype : `${dtype.encoder_model}+${dtype.decoder_model_merged}`;

export function groupKey(group: ReturnType<typeof groupOf>): string {
  return JSON.stringify([group.modelId, group.task, dtypeKey(group.dtype), group.device, group.gpuGroup, group.engine, group.os, group.transformers, group.workload]);
}

/** Below these counts a number says more about one person's machine than about the model, so readers get null. */
const ENOUGH_RUNS = 5;
const ENOUGH_LOADS = 20;

const whenEnough = (sketch: Sketch) => (countOf(sketch) >= ENOUGH_RUNS ? medianOf(sketch) : null);

/** What the public may read of a tally. */
export function published(tally: Tally) {
  return {
    loads: tally.loads,
    loadFailures: tally.loads >= ENOUGH_LOADS ? tally.loadFailures : null,
    runs: tally.runs,
    runFailures: tally.runs >= ENOUGH_LOADS ? tally.runFailures : null,
  };
}

/** Its `runs` are the ones the medians came from. */
export function publishedSpeeds(tally: Tally) {
  return {
    runs: countOf(tally.speed),
    speed: whenEnough(tally.speed),
    ttftMs: whenEnough(tally.ttftMs),
    prefillTokensPerSecond: whenEnough(tally.prefillTokensPerSecond),
  };
}
