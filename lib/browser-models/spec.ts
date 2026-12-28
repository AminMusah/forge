import { dtypePlan, type HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

import type { Device } from "./stats";

/** The installed transformers.js, as every run record names it. verify:test fails when the package moves on. */
export const TRANSFORMERS_VERSION = "4.2.0";

/** The quantizations Forge offers, smallest download first: a model that ships several defaults to the first. */
export const DTYPES = ["q4", "q4f16", "int8", "q8", "fp16", "fp32"] as const;

export type Dtype = (typeof DTYPES)[number];

/** Verified coherent across GPUs; q4f16 degenerates into loops on some of them. */
export const DEFAULT_DTYPE: Dtype = "q4";

/** The dtype per ONNX session, or one dtype for all of them. */
export type DtypePlan = Dtype | Readonly<Record<string, Dtype>>;

declare const loadSpec: unique symbol;

/**
 * Exactly what pipeline() in the worker and ModelRegistry on the main thread
 * receive, so loading and accounting can't disagree about a model's files. Only
 * loadSpecFor() makes one.
 */
export interface LoadSpec {
  readonly [loadSpec]: true;
  readonly task: HfTask;
  readonly modelId: string;
  /** What transformers.js loads: the Hub repo itself, or the saved copy of a local model's files. */
  readonly filesId: string;
  /** The commit to load, for a model opened from a shared link. */
  readonly revision?: string;
  readonly dtype: DtypePlan;
  /** WebGPU, unless the client knows this load has to go to the CPU (see placed() in client.ts). */
  readonly device: Device;
}

export function loadSpecFor(model: Pick<Model, "id" | "task" | "dtype" | "filesId" | "revision">, dtype?: Dtype): LoadSpec {
  return {
    task: model.task,
    modelId: model.id,
    filesId: model.filesId ?? model.id,
    revision: model.revision,
    dtype: dtypePlan(model.task, dtype ?? model.dtype ?? DEFAULT_DTYPE),
    device: "webgpu",
  } as LoadSpec;
}
