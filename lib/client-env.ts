import { useCallback, useSyncExternalStore } from "react";

import { hasWebGPU } from "@/lib/browser-models";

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

let webgpu: boolean | undefined;

function probeWebGPU(onAnswer: () => void) {
  void hasWebGPU().then((has) => {
    webgpu = has;
    onAnswer();
  });
  return () => {};
}

/** Whether this browser has a WebGPU adapter: undefined until the async probe answers. */
export function useHasWebGPU(): boolean | undefined {
  return useClientSnapshot(() => webgpu, undefined, probeWebGPU);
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
