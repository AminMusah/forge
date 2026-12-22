import { useCallback, useSyncExternalStore } from "react";

import { webgpuAdapter, type GpuAdapter } from "@/lib/browser-models";

const never = () => () => {};

/**
 * Reads a value only the browser has. The server's HTML and hydration both use
 * `server`, so they agree, and React then re-renders with `read()`. `read` must
 * return an identical value until it changes. Keep `subscribe` stable across
 * renders, and leave it out for a value that never changes.
 */
export function useClientSnapshot<T>(
  read: () => T,
  server: T,
  subscribe: (onChange: () => void) => () => void = never
): T {
  return useSyncExternalStore(subscribe, read, () => server);
}

let adapter: GpuAdapter | null | undefined;

function probeWebGPU(onAnswer: () => void) {
  void webgpuAdapter().then((found) => {
    adapter = found;
    onAnswer();
  });
  return () => {};
}

/** The adapter WebGPU would use in this browser, null without one, undefined until the async probe answers. */
export function useWebGPUAdapter(): GpuAdapter | null | undefined {
  return useClientSnapshot(() => adapter, undefined, probeWebGPU);
}

/** Whether this browser has a WebGPU adapter: undefined until the async probe answers. */
export function useHasWebGPU(): boolean | undefined {
  const found = useWebGPUAdapter();
  return found === undefined ? undefined : found !== null;
}

/** False on the server and while hydrating, true after. */
export function useMounted(): boolean {
  return useClientSnapshot(() => true, false);
}

/** Whether a media query matches. False until the page has hydrated. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query]
  );
  return useClientSnapshot(() => window.matchMedia(query).matches, false, subscribe);
}
