import { defineSchema, defineTable } from "convex/server";
import { v, type VAny, type VString } from "convex/values";

import type { RunRecord } from "@/lib/browser-models/run-record";

/**
 * runRecordSchema (lib/browser-models/run-record.ts) is the only definition of a
 * record, and /api/runs, the one holder of the write secret, has parsed every
 * record with it. Spelling the shape again here would be a second definition.
 */
export const parsedByRoute = <T>() => v.any() as VAny<T>;
/** A string whose values runRecordSchema limits. */
export const oneOf = <T extends string>() => v.string() as VString<T>;

const sketch = v.array(v.object({ bucket: v.number(), count: v.number() }));

/** What a set of runs adds up to. See summary.ts. */
export const tallyFields = {
  loads: v.number(),
  loadFailures: v.number(),
  runs: v.number(),
  runFailures: v.number(),
  /** Decode tokens per second for a chat model, inference milliseconds for a playground model. */
  speed: sketch,
  /** The next two are kept for standard chat runs only: a real prompt has any length. */
  ttftMs: sketch,
  prefillTokensPerSecond: sketch,
};

export default defineSchema({
  /**
   * Every accepted record. `day` is the only time Forge writes, but Convex adds
   * _creationTime (the arrival, in milliseconds) to every document and has no way
   * to leave it out. No function may read or return it.
   */
  runs: defineTable({
    day: v.string(),
    record: parsedByRoute<RunRecord>(),
  }),

  /** One running total per combination of the fields above `volume`, updated in the same transaction as its run. */
  summaries: defineTable({
    /** groupKey() of those fields. */
    key: v.string(),
    modelId: v.string(),
    task: oneOf<RunRecord["task"]>(),
    dtype: parsedByRoute<RunRecord["dtype"]>(),
    device: oneOf<RunRecord["device"]>(),
    /** gpuGroup() of the record's GPU. */
    gpuGroup: v.string(),
    engine: oneOf<RunRecord["engine"]>(),
    os: oneOf<RunRecord["os"]>(),
    transformers: v.string(),
    /** Null for real use. */
    workload: v.union(v.null(), oneOf<Workload>()),
    /** Loads plus runs, so that a bounded read of a group gets its best-measured models. */
    volume: v.number(),
    ...tallyFields,
  })
    .index("by_key", ["key"])
    .index("by_group", ["task", "gpuGroup", "volume"]),
});

export type Workload = Extract<RunRecord["origin"], { kind: "standard" }>["workload"];
