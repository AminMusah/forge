import { markBenchmarkShared, maySendRuns, mayShareBenchmark } from "@/hooks/use-run-sharing-store";
import { api } from "@/lib/api/client";
import { subscribeJobs, webgpuAdapter, type JobReport } from "@/lib/browser-models";
import { runRecord, type RunRecord } from "@/lib/browser-models/run-record";
import { DETACHED } from "@/lib/lifetime";

/**
 * The one sender of run records. Each is posted once, whatever comes back: a
 * lost sample costs nothing, and nobody using Forge may notice this. One request
 * at a time, so a slow store holds a single connection, and what waits is in
 * memory only: records the tab hasn't sent when it closes are lost.
 */

/** Runs that finish while a post is under way. Past this many the store is too slow to be worth waiting for. */
const MAX_WAITING = 20;

/**
 * Records of real use that one tab sends in a minute. A playground on a live
 * camera runs its model on frame after frame, and a record of each would drown
 * out everyone else's and use up the rate limit /api/runs shares with codegen.
 */
const MAX_USE_PER_MINUTE = 6;

let waiting = 0;
let useSentAt: number[] = [];
let lastPost: Promise<unknown> = Promise.resolve();
/** The server said it has no store, which a page built with one can still meet. */
let noStore = false;

async function post(record: RunRecord): Promise<boolean> {
  if (noStore || !maySendRuns()) return false;
  // A body that breaks off rejects, past what callApi turns into a result.
  const answer = await api.runs(record, { signal: DETACHED }).catch(() => null);
  noStore = Boolean(answer?.ok && answer.value.result === "not-configured");
  return Boolean(answer?.ok && answer.value.result === "stored");
}

/** Takes one of the minute's places, whatever the run came to: keeping only failures would make a model look worse than it is. */
function takeUsePlace(): boolean {
  const now = performance.now();
  useSentAt = useSentAt.filter((at) => now - at < 60_000);
  if (useSentAt.length >= MAX_USE_PER_MINUTE) return false;
  useSentAt.push(now);
  return true;
}

/** Sends one record, while the person allows it. Resolves with whether the benchmark has it. */
export async function share(report: JobReport): Promise<boolean> {
  if (noStore || !maySendRuns()) return false;
  const record = runRecord(report, { gpu: await webgpuAdapter(), browser: navigator, origin: report.origin });
  if (!record || waiting >= MAX_WAITING) return false;
  if (report.origin.kind === "use" && !takeUsePlace()) return false;
  waiting++;
  const posted = lastPost.then(() => {
    waiting--;
    return post(record);
  });
  lastPost = posted;
  return posted;
}

export type Sharing = "shared" | "shared-today" | "not-shared";

/** Sends the record of a whole benchmark, unless this browser shared one of the model in the last day. */
export async function shareBenchmark(report: JobReport): Promise<Sharing> {
  const { modelId } = report.spec;
  const ending = report.outcome.result === "failed" ? "failed" : "worked";
  if (maySendRuns() && !mayShareBenchmark(modelId, ending)) return "shared-today";
  if (!(await share(report))) return "not-shared";
  markBenchmarkShared(modelId, ending);
  return "shared";
}

/** Starts sending records of the jobs of real use that end, up to MAX_USE_PER_MINUTE. Returns the way to stop. A standard run sends its own, once. */
export function shareRuns(): () => void {
  return subscribeJobs((report) => {
    if (report.origin.kind === "use") void share(report);
  });
}
