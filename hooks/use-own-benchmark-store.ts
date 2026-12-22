import { create } from "zustand";

import { gpuGroup } from "@/lib/benchmark/gpu-group";
import { dtypeKey, type RunRecord } from "@/lib/browser-models/run-record";
import { persisted } from "@/lib/persisted";

/**
 * The speed of the last benchmark this browser ran of each model, shared or not.
 * It is shown beside the community's numbers and never leaves the browser.
 */

/** Everything two speeds must have in common to compare. */
export type Benchmarked = Pick<RunRecord, "modelId" | "task" | "device" | "gpu" | "transformers"> & {
  dtype: Parameters<typeof dtypeKey>[0];
  workload: string;
};

/** Tokens per second for a chat model, milliseconds for a playground model, by keyOf(). */
interface OwnBenchmarks {
  speeds: Record<string, number>;
}

const keyOf = ({ modelId, task, dtype, device, gpu, transformers, workload }: Benchmarked) =>
  JSON.stringify([modelId, task, dtypeKey(dtype), device, gpuGroup(gpu), transformers, workload]);

function parse(stored: unknown): OwnBenchmarks {
  const { speeds } = (stored ?? {}) as { speeds?: unknown };
  return { speeds: Object.fromEntries(Object.entries(speeds ?? {}).filter((entry): entry is [string, number] => Number.isFinite(entry[1]) && entry[1] > 0)) };
}

const useOwnBenchmarkStore = create<OwnBenchmarks>()(
  persisted<OwnBenchmarks, OwnBenchmarks>(() => ({ speeds: {} }), {
    name: "forge-own-benchmarks",
    version: 1,
    partialize: ({ speeds }) => ({ speeds }),
    migrate: parse,
    parse,
  })
);

/** HydrationGate calls this once, on mount. */
export function rehydrateOwnBenchmarks(): void {
  // zustand leaves `persist` out when the browser has no storage at all.
  void (useOwnBenchmarkStore as { persist?: (typeof useOwnBenchmarkStore)["persist"] }).persist?.rehydrate();
}

export function rememberOwnBenchmark(benchmarked: Benchmarked, speed: number): void {
  try {
    useOwnBenchmarkStore.setState(({ speeds }) => ({ speeds: { ...speeds, [keyOf(benchmarked)]: speed } }));
  } catch {
    // Storage is full or refused. The result is on screen, and memory has it until the tab closes.
  }
}

export function useOwnBenchmark(benchmarked: Benchmarked): number | undefined {
  return useOwnBenchmarkStore((s) => s.speeds[keyOf(benchmarked)]);
}
