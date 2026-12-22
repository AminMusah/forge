import { ConvexError, v } from "convex/values";

import type { RunRecord } from "@/lib/browser-models/run-record";

import { env, mutation } from "./_generated/server";
import { parsedByRoute } from "./schema";
import { groupKey, groupOf, mergeTallies, tallyOf, volumeOf } from "./summary";

/**
 * Public, because the web server calls it from outside Convex. The secret is
 * what keeps everyone else out: only /api/runs, which checks a record before it
 * sends it, holds it.
 */
export const add = mutation({
  args: { secret: v.string(), record: parsedByRoute<RunRecord>() },
  returns: v.null(),
  handler: async (ctx, { secret, record }) => {
    if (!env.BENCHMARK_WRITE_SECRET || secret !== env.BENCHMARK_WRITE_SECRET) throw new ConvexError("forbidden");

    await ctx.db.insert("runs", { day: new Date().toISOString().slice(0, 10), record });

    const added = tallyOf(record);
    if (volumeOf(added) === 0) return null;
    const group = groupOf(record);
    const key = groupKey(group);
    const summary = await ctx.db
      .query("summaries")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    const tally = summary ? mergeTallies(summary, added) : added;
    if (summary) await ctx.db.patch(summary._id, { ...tally, volume: volumeOf(tally) });
    else await ctx.db.insert("summaries", { key, ...group, ...tally, volume: volumeOf(tally) });
    return null;
  },
});
