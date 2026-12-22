import { maySendRuns } from "@/hooks/use-run-sharing-store";
import { api } from "@/lib/api/client";
import { subscribeJobs, webgpuAdapter, type JobReport } from "@/lib/browser-models";
import { runRecord, type RunRecord } from "@/lib/browser-models/run-record";
import { DETACHED } from "@/lib/lifetime";

/**
 * The one sender of run records from real use. Each is posted once, whatever
 * comes back: a lost sample costs nothing, and nobody using Forge may notice
 * this. One request at a time, so a slow store holds a single connection, and
 * what waits is in memory only: records the tab hasn't sent when it closes are
 * lost.
 */

/** Runs that finish while a post is under way. Past this many the store is too slow to be worth waiting for. */
const MAX_WAITING = 20;

const waiting: RunRecord[] = [];
let posting = false;
/** The server said it has no store, which a page built with one can still meet. */
let noStore = false;

async function postWaiting(): Promise<void> {
  if (posting) return;
  posting = true;
  for (let record = waiting.shift(); record; record = waiting.shift()) {
    if (noStore || !maySendRuns()) continue;
    // A body that breaks off rejects, past what callApi turns into a result.
    const answer = await api.runs(record, { signal: DETACHED }).catch(() => null);
    noStore = Boolean(answer?.ok && answer.value.result === "not-configured");
  }
  posting = false;
}

async function share(report: JobReport): Promise<void> {
  if (noStore || !maySendRuns()) return;
  const record = runRecord(report, { gpu: await webgpuAdapter(), browser: navigator, origin: { kind: "use" } });
  if (!record || waiting.length >= MAX_WAITING) return;
  waiting.push(record);
  await postWaiting();
}

/** Starts sending a record of every job that ends, while the person allows it. Returns the way to stop. */
export function shareRuns(): () => void {
  return subscribeJobs((report) => void share(report));
}
