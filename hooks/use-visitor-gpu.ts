"use client";

import * as React from "react";

import type { Gpu } from "@/lib/benchmark/gpu-group";
import { webgpuAdapter } from "@/lib/browser-models";
import { recordedGpu } from "@/lib/browser-models/run-record";

/** This browser's GPU as a run record names it: null without WebGPU, undefined until the browser answers. */
export function useVisitorGpu(): Gpu | undefined {
  const [gpu, setGpu] = React.useState<Gpu>();
  React.useEffect(() => {
    let live = true;
    void webgpuAdapter().then((adapter) => {
      if (live) setGpu(recordedGpu(adapter));
    });
    return () => {
      live = false;
    };
  }, []);
  return gpu;
}
