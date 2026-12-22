import { create } from "zustand";

import type { RunStats } from "@/lib/browser-models";

/**
 * What a browser model last measured on this device, keyed by model id. Not
 * persisted: a stored number would just be a stale guess about different
 * hardware. Absent means not measured yet. Written by whatever runs the model,
 * read by the model chip and the playground.
 */
export interface ModelPerf {
  loadMs?: number;
  decodeTokensPerSecond?: number;
  inferenceMs?: number;
}

interface ModelPerfStore {
  stats: Record<string, ModelPerf>;
  setStats: (modelId: string, stats: RunStats) => void;
}

export const useModelPerfStore = create<ModelPerfStore>((set) => ({
  stats: {},
  setStats: (modelId, run) =>
    set((state) => {
      // A run on a warm model measures no load, and a one-token reply no rate, so
      // the last real number stays on screen.
      const perf = { ...state.stats[modelId] };
      if (run.load.source !== "memory") perf.loadMs = run.load.ms;
      if (run.kind === "inference") perf.inferenceMs = run.inferenceMs;
      if (run.kind === "generation" && run.decodeTokensPerSecond !== null) perf.decodeTokensPerSecond = run.decodeTokensPerSecond;
      return { stats: { ...state.stats, [modelId]: perf } };
    }),
}));
