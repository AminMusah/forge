import { create } from "zustand";

import { serverStoresRuns } from "@/lib/deployment/client";
import { persisted } from "@/lib/persisted";

/**
 * Whether this browser shares its run records. On unless the person turns it
 * off, but nothing leaves before the notice was on their screen, and only their
 * answer is stored.
 */

type Answer = "on" | "off";

interface Stored {
  answer: Answer | null;
}

interface RunSharing extends Stored {
  /** The stored answer was read, and storage can keep a new one. */
  ready: boolean;
  /** The notice was on screen in this tab. */
  noticed: boolean;
}

const NAME = "forge-run-sharing";

function parse(stored: unknown): Stored {
  const { answer } = (stored ?? {}) as { answer?: unknown };
  return { answer: answer === "on" || answer === "off" ? answer : null };
}

const useRunSharingStore = create<RunSharing>()(
  persisted<RunSharing, Stored>(() => ({ answer: null, ready: false, noticed: false }), {
    name: NAME,
    version: 1,
    partialize: ({ answer }) => ({ answer }),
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
