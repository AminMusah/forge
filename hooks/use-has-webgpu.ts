"use client";

import * as React from "react";

import { hasWebGPU } from "@/lib/browser-models";

/**
 * Whether this browser has a WebGPU adapter: undefined until the async probe
 * answers, which is always after hydration, so render can't mismatch the server.
 */
export function useHasWebGPU(): boolean | undefined {
  const [has, setHas] = React.useState<boolean>();
  React.useEffect(() => {
    let live = true;
    void hasWebGPU().then((value) => {
      if (live) setHas(value);
    });
    return () => {
      live = false;
    };
  }, []);
  return has;
}
