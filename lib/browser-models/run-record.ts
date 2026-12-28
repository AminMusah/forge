import { z } from "zod";

import { FAILURE_CODES } from "@/lib/forge-error";
import { hfTasks, type HfTask } from "@/lib/tasks";

import type { JobReport } from "./client";
import { DTYPES, TRANSFORMERS_VERSION } from "./spec";
import { DEVICES, type RunStats } from "./stats";
import type { GpuAdapter } from "./webgpu";

export { DTYPES, TRANSFORMERS_VERSION };

/**
 * Everything one run may record, and the only definition of it: the browser
 * builds a record with runRecord() and a server must parse it with the same
 * schema. No text from a run can fit. Every object refuses keys it doesn't
 * name, and every string is one of a fixed list or a short pattern with no
 * spaces. There is no identifier and no time in it; whoever stores a record
 * can note the day it arrived.
 *
 * verify:test fails when a field is added that could hold free text.
 *
 * Import it by this path, on the server and in the browser alike. The index
 * also starts the worker, which a server route can't bundle.
 */

/** A Hub repo id, always with its owner. runRecord() decides whether an id may be recorded at all. */
const hubId = z
  .string()
  .max(193)
  .regex(/^[A-Za-z0-9][\w.-]{0,95}\/[\w.-]{1,96}$/);

/** GPUAdapterInfo's vendor and architecture are normalized identifiers: "intel", "gen-12lp". */
const slug = z
  .string()
  .max(32)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const version = z
  .string()
  .max(11)
  .regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/);

const dtype = z.enum(DTYPES);
const ms = z.number().nonnegative();
const tokens = z.int().positive();
const perSecond = z.number().positive().nullable();
/** See RunStats.firstRun: slower than the model's own speed on WebGPU. */
const firstRun = z.boolean();

const load = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("memory") }),
  z.strictObject({
    source: z.enum(["cache", "download"]),
    ms,
    phases: z.strictObject({ filesMs: ms, sessionMs: ms }).nullable(),
  }),
]);

const work = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("load") }),
  z.strictObject({
    kind: z.literal("generation"),
    firstRun,
    promptTokens: tokens,
    newTokens: tokens,
    ttftMs: ms,
    prefillTokensPerSecond: perSecond,
    decodeTokensPerSecond: perSecond,
  }),
  z.strictObject({ kind: z.literal("inference"), firstRun, inferenceMs: ms }),
]);

export const runRecordSchema = z.strictObject({
  v: z.literal(1),
  runtime: z.enum(["browser"]),
  transformers: version,
  modelId: hubId,
  task: z.enum(hfTasks as [HfTask, ...HfTask[]]),
  /** One quantization for every graph, or one per graph for the tasks whose dtypePlan() splits them. */
  dtype: z.union([dtype, z.strictObject({ encoder_model: dtype, decoder_model_merged: dtype })]),
  /** Where the job ran, or was running when it failed or was stopped. "wasm" is the CPU, after WebGPU refused the model. */
  device: z.enum(DEVICES),
  /** Null without an adapter. A name the browser withholds, or that isn't a normalized one, is null. */
  gpu: z.strictObject({ vendor: slug.nullable(), architecture: slug.nullable() }).nullable(),
  engine: z.enum(["blink", "gecko", "webkit", "other"]),
  os: z.enum(["windows", "macos", "linux", "android", "ios", "chromeos", "other"]),
  /**
   * "use" is a person using Forge, one record per job. A standard run does fixed
   * work, named by its workload, so its speeds compare. It leaves one record for
   * all its jobs: `load` is how it got the model, and `work` the median of its
   * measured runs.
   */
  origin: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("use") }),
    z.strictObject({ kind: z.literal("standard"), workload: z.enum(["chat-v1", "playground-v1"]) }),
  ]),
  outcome: z.discriminatedUnion("result", [
    z.strictObject({ result: z.literal("worked"), load, work }),
    z.strictObject({ result: z.literal("failed"), phase: z.enum(["load", "run"]), code: z.enum(FAILURE_CODES) }),
    z.strictObject({ result: z.literal("stopped") }),
  ]),
});

export type RunRecord = z.infer<typeof runRecordSchema>;

/** One string per quantization, whatever order an object's keys come in. */
export const dtypeKey = (dtype: string | Readonly<Record<string, string>>) =>
  typeof dtype === "string" ? dtype : `${dtype.encoder_model}+${dtype.decoder_model_merged}`;

/** What the record keeps of a browser: its engine and OS family. */
type Browser = Pick<Navigator, "userAgent" | "maxTouchPoints">;

function osOf({ userAgent, maxTouchPoints }: Browser): RunRecord["os"] {
  // An iPad asks for desktop sites as a Mac, but no Mac has a touch screen.
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return "ios";
  if (/Android/.test(userAgent)) return "android";
  if (/Windows/.test(userAgent)) return "windows";
  if (/Macintosh/.test(userAgent)) return "macos";
  if (/CrOS/.test(userAgent)) return "chromeos";
  if (/Linux/.test(userAgent)) return "linux";
  return "other";
}

function engineOf(browser: Browser): RunRecord["engine"] {
  // Every browser on iOS is WebKit, whatever its name.
  if (osOf(browser) === "ios") return "webkit";
  if (/Firefox\//.test(browser.userAgent)) return "gecko";
  if (/Chrom(e|ium)\//.test(browser.userAgent)) return "blink";
  if (/AppleWebKit\//.test(browser.userAgent)) return "webkit";
  return "other";
}

const slugOrNull = (name: string) => slug.safeParse(name).data ?? null;

/** An adapter as a record names it. */
export const recordedGpu = (gpu: GpuAdapter | null): RunRecord["gpu"] =>
  gpu && { vendor: slugOrNull(gpu.vendor), architecture: slugOrNull(gpu.architecture) };

/** The record names the device and the dtype once, for every outcome. */
function worked({ load, device, dtype, ...work }: RunStats): Extract<RunRecord["outcome"], { result: "worked" }> {
  return { result: "worked", load, work };
}

/**
 * The record of one job, or null when it may not be recorded: the model isn't
 * known to be public (JobReport.isPublic) or came from a shared link, the job measured nothing, or
 * something in it doesn't fit the schema.
 */
export function runRecord(
  { spec, isPublic, outcome }: JobReport,
  { gpu, browser, origin }: { gpu: GpuAdapter | null; browser: Browser; origin: RunRecord["origin"] }
): RunRecord | null {
  if (!isPublic || spec.revision !== undefined || (outcome.result === "worked" && !outcome.stats)) return null;
  const record = {
    v: 1,
    runtime: "browser",
    transformers: TRANSFORMERS_VERSION,
    modelId: spec.modelId,
    task: spec.task,
    dtype: spec.dtype,
    device: spec.device,
    gpu: recordedGpu(gpu),
    engine: engineOf(browser),
    os: osOf(browser),
    origin,
    outcome: outcome.result === "worked" ? worked(outcome.stats!) : outcome,
  } satisfies Record<keyof RunRecord, unknown>;
  return runRecordSchema.safeParse(record).data ?? null;
}
