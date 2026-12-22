import { v } from "convex/values";

import { gpuGroup, gpuOf, type Gpu } from "@/lib/benchmark/gpu-group";
import { dtypeKey, type RunRecord } from "@/lib/browser-models/run-record";

import { query } from "./_generated/server";
import { oneOf, type Workload } from "./schema";
import { mergeTallies, published, publishedSpeeds, type Tally } from "./summary";

/** At most this many summaries per read. Convex stops a query at 16 MiB, and a summary is at most about 40 KB. */
const MAX_SUMMARIES = 300;
/** At most this many GPU groups per task, one index read and one summary each. */
const MAX_GROUPS = 200;

/** The GPU groups with anything measured for a task. `complete` is false when there are more. */
export const groups = query({
  args: { task: oneOf<RunRecord["task"]>() },
  handler: async (ctx, { task }) => {
    const found: Gpu[] = [];
    let last = "";
    // Convex has no distinct, so each read starts past the last group and stops at the first summary after it.
    while (found.length < MAX_GROUPS) {
      const summary = await ctx.db
        .query("summaries")
        .withIndex("by_group", (q) => q.eq("task", task).gt("gpuGroup", last))
        .first();
      if (!summary) return { complete: true, groups: found };
      found.push(gpuOf(summary.gpuGroup));
      last = summary.gpuGroup;
    }
    return { complete: false, groups: found };
  },
});

/**
 * Every model measured for a task on one GPU group, with its browsers and
 * operating systems added up, or only the ones asked for. `complete` is false
 * when the least-measured summaries of the group were left out.
 */
export const forGroup = query({
  args: {
    task: oneOf<RunRecord["task"]>(),
    gpu: v.union(v.null(), v.object({ vendor: v.union(v.string(), v.null()), architecture: v.union(v.string(), v.null()) })),
    engine: v.optional(v.string()),
    os: v.optional(v.string()),
  },
  handler: async (ctx, { task, gpu, engine, os }) => {
    const summaries = await ctx.db
      .query("summaries")
      .withIndex("by_group", (q) => q.eq("task", task).eq("gpuGroup", gpuGroup(gpu)))
      .order("desc")
      .take(MAX_SUMMARIES);

    const models = new Map<string, { of: (typeof summaries)[number]; all: Tally; byWorkload: Map<Workload | null, Tally> }>();
    for (const summary of summaries) {
      if ((engine && summary.engine !== engine) || (os && summary.os !== os)) continue;
      const key = JSON.stringify([summary.modelId, dtypeKey(summary.dtype), summary.device, summary.transformers]);
      const model = models.get(key);
      if (!model) {
        models.set(key, { of: summary, all: summary, byWorkload: new Map([[summary.workload, summary]]) });
        continue;
      }
      model.all = mergeTallies(model.all, summary);
      const sameWork = model.byWorkload.get(summary.workload);
      model.byWorkload.set(summary.workload, sameWork ? mergeTallies(sameWork, summary) : summary);
    }

    return {
      complete: summaries.length < MAX_SUMMARIES,
      models: [...models.values()].map(({ of, all, byWorkload }) => {
        const use = byWorkload.get(null);
        return {
          modelId: of.modelId,
          dtype: of.dtype,
          device: of.device,
          transformers: of.transformers,
          ...published(all),
          /** Median speed in real use, whatever the prompt or input. Shown as typical, never ranked. `tries` has the runs without a speed too, like the first after a load. */
          typical: use ? { tries: use.runs, runs: publishedSpeeds(use).runs, speed: publishedSpeeds(use).speed } : null,
          /** The comparable speeds, per workload version. */
          standard: [...byWorkload].flatMap(([workload, tally]) => (workload ? [{ workload, ...publishedSpeeds(tally) }] : [])),
        };
      }),
    };
  },
});
