import { create } from "zustand";

import { serverStoresRuns } from "@/lib/deployment/client";
import { persisted } from "@/lib/persisted";

/**
 * Whether this browser shares its run records. On unless the person turns it
 * off, but nothing leaves before the notice was on their screen. It keeps their
 * answer and when it last shared a benchmark of each model, and sends neither.
 */

type Answer = "on" | "off";

/** A model that fails its benchmark can still share a result once it works. */
type Ending = "worked" | "failed";

interface Stored {
  answer: Answer | null;
  /** When the last benchmark that ended so was shared, by model id. */
  benchmarks: Record<Ending, Record<string, number>>;
}

interface RunSharing extends Stored {
  /** The stored answer was read, and storage can keep a new one. */
  ready: boolean;
  /** The notice was on screen in this tab. */
  noticed: boolean;
}

const NAME = "forge-run-sharing";
const DAY_MS = 24 * 60 * 60_000;

/** A time in the future is a clock that was wrong, and must not block for longer than a day. */
const isRecent = (at: unknown): at is number => typeof at === "number" && at <= Date.now() && Date.now() - at < DAY_MS;

const recent = (times: unknown) => Object.fromEntries(Object.entries(times ?? {}).filter((entry): entry is [string, number] => isRecent(entry[1])));

function parse(stored: unknown): Stored {
  const { answer, benchmarks } = (stored ?? {}) as { answer?: unknown; benchmarks?: Partial<Record<Ending, unknown>> | null };
  return {
    answer: answer === "on" || answer === "off" ? answer : null,
    benchmarks: { worked: recent(benchmarks?.worked), failed: recent(benchmarks?.failed) },
  };
}

const useRunSharingStore = create<RunSharing>()(
  persisted<RunSharing, Stored>(() => ({ answer: null, benchmarks: { worked: {}, failed: {} }, ready: false, noticed: false }), {
    name: NAME,
    version: 1,
    partialize: ({ answer, benchmarks }) => ({ answer, benchmarks }),
    migrate: parse,
    parse,
  })
);

/** Every update is also written to storage, which throws when it is full or refused. Memory has the new state by then. */
function update(state: Partial<RunSharing>): boolean {
  try {
    useRunSharingStore.setState(state);
    return true;
  } catch {
    return false;
  }
}

/** Turning it off in one tab turns it off in all of them. */
const onStorage = ({ key }: StorageEvent) => {
  if (key === NAME && useRunSharingStore.getState().ready) void useRunSharingStore.persist.rehydrate();
};

/** HydrationGate calls this once, on mount. A browser that can't keep an answer is never asked, and never sends. */
export function rehydrateRunSharing(): void {
  // zustand leaves `persist` out when the browser has no storage at all.
  const { persist } = useRunSharingStore as { persist?: (typeof useRunSharingStore)["persist"] };
  if (!persist) return;
  void persist.rehydrate();
  window.addEventListener("storage", onStorage);
  if (update({})) update({ ready: true });
}

export function answerRunSharing(answer: Answer): void {
  if (!update({ answer })) update({ ready: false });
}

export function markNoticed(): void {
  update({ noticed: true });
}

export type RunSharingStatus =
  /** This Forge stores no records, or the browser can't keep an answer. */
  | "unavailable"
  /** Global Privacy Control is on, which outranks a stored answer. */
  | "refused-by-browser"
  | "unanswered"
  | Answer;

function statusOf({ ready, answer }: RunSharing): RunSharingStatus {
  // `ready` comes first: it is false on the server, where there is no document.
  if (!ready || !serverStoresRuns()) return "unavailable";
  if ((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl) return "refused-by-browser";
  return answer ?? "unanswered";
}

export function useRunSharing(): RunSharingStatus {
  return useRunSharingStore(statusOf);
}

/** Ask at the moment of sending: the answer can change while a model runs. */
export function maySendRuns(): boolean {
  const state = useRunSharingStore.getState();
  const status = statusOf(state);
  return status === "on" || (status === "unanswered" && state.noticed);
}

/**
 * A ranking takes five benchmarks and no record says who sent it, so one browser
 * shares one a day of each model. Otherwise one person could rank a model alone.
 */
const sharedToday = ({ benchmarks }: RunSharing, modelId: string, ending: Ending) => isRecent(benchmarks[ending][modelId]);

export function useBenchmarkSharedToday(modelId: string): boolean {
  return useRunSharingStore((s) => sharedToday(s, modelId, "worked"));
}

export function mayShareBenchmark(modelId: string, ending: Ending): boolean {
  return !sharedToday(useRunSharingStore.getState(), modelId, ending);
}

export function markBenchmarkShared(modelId: string, ending: Ending): void {
  const { benchmarks } = useRunSharingStore.getState();
  update({ benchmarks: { ...benchmarks, [ending]: { ...recent(benchmarks[ending]), [modelId]: Date.now() } } });
}
