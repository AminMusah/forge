import { create } from "zustand";

import { benchmarkWasOffered, markBenchmarkOffered } from "@/hooks/use-model-store";
import { subscribeJobs } from "@/lib/browser-models";

/**
 * The models whose benchmark is on offer in this tab. Each is offered once in
 * this browser, after its first load, and stays until it is taken or dismissed.
 */
const useBenchmarkOfferStore = create<{ open: Record<string, boolean> }>(() => ({ open: {} }));

const setOpen = (modelId: string, open: boolean) =>
  useBenchmarkOfferStore.setState((s) => ({ open: { ...s.open, [modelId]: open } }));

subscribeJobs(({ spec: { modelId }, origin, outcome }) => {
  if (origin.kind !== "use" || outcome.result !== "worked" || !outcome.stats) return;
  if (outcome.stats.load.source !== "memory" && !benchmarkWasOffered(modelId)) setOpen(modelId, true);
});

export function useBenchmarkOffered(modelId: string | undefined): boolean {
  return useBenchmarkOfferStore((s) => Boolean(modelId && s.open[modelId]));
}

export function closeBenchmarkOffer(modelId: string): void {
  markBenchmarkOffered(modelId);
  setOpen(modelId, false);
}
