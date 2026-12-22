import type { RunRecord } from "@/lib/browser-models/run-record";

export type Gpu = RunRecord["gpu"];

/** "intel/gen-12lp". A name the browser withheld is "?", and no adapter at all is "none". */
export function gpuGroup(gpu: Gpu): string {
  return gpu ? `${gpu.vendor ?? "?"}/${gpu.architecture ?? "?"}` : "none";
}

/** The GPU a group stands for. A slug holds neither "/" nor "?". */
export function gpuOf(group: string): Gpu {
  if (group === "none") return null;
  const [vendor, architecture] = group.split("/").map((name) => (name === "?" ? null : name));
  return { vendor, architecture };
}

/** Fits after "on": "intel gen-12lp GPUs". */
export function gpuName(gpu: Gpu): string {
  if (!gpu) return "devices without WebGPU";
  const name = [gpu.vendor, gpu.architecture].filter(Boolean).join(" ");
  return name ? `${name} GPUs` : "GPUs the browser doesn't name";
}
