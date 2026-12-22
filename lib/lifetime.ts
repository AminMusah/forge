import { useLayoutEffect, useState, useSyncExternalStore } from "react";

/**
 * Work that deliberately outlives every component: a model download, a
 * credential save, or a run nothing can cancel yet. Named so choosing it is
 * visible in review.
 */
export const DETACHED: AbortSignal = new AbortController().signal;

/** `parent`, for work that can also find its own reason to stop. */
export function stoppable(parent: AbortSignal): { signal: AbortSignal; stop(reason: unknown): void } {
  const own = new AbortController();
  return { signal: AbortSignal.any([parent, own.signal]), stop: (reason) => own.abort(reason) };
}

export interface RunHandlers<T> {
  onResult?(value: T): void;
  onError?(error: unknown): void;
  /** The user stopped the run. A run replaced by a newer one, or ended by an unmount, is silent. */
  onStopped?(): void;
  /** Wait this long after start() before running, so a burst of starts runs once. */
  debounceMs?: number;
}

/** Handlers are guarded; a write the run makes itself after an await is not, so call `signal.throwIfAborted()` before it. */
type RunFn<A extends unknown[], T> = (signal: AbortSignal, ...args: A) => Promise<T>;

export interface LatestRun<A extends unknown[]> {
  /** Aborts the previous run, then starts this one. Stable across renders. */
  start(...args: A): void;
  /** Aborts the current run, if any. Stable across renders. */
  stop(): void;
  /** True from start(), debounce included, until the run settles or stops. */
  readonly running: boolean;
}

/** The part of useLatestRun that isn't React, so verify can test it in Node. */
export function createLatestRun<A extends unknown[], T>() {
  let current: AbortController | null = null;
  let mounted = true;
  let run: RunFn<A, T>;
  let handlers: RunHandlers<T>;
  const listeners = new Set<() => void>();

  const setCurrent = (next: AbortController | null) => {
    const changed = (current === null) !== (next === null);
    const previous = current;
    current = next;
    previous?.abort();
    if (changed) for (const listener of listeners) listener();
  };

  return {
    configure(nextRun: RunFn<A, T>, nextHandlers: RunHandlers<T>) {
      run = nextRun;
      handlers = nextHandlers;
    },
    mount() {
      mounted = true;
      return () => {
        mounted = false;
        setCurrent(null);
      };
    },
    start(...args: A) {
      // An async caller can outlive the component, and nothing would abort a run started then.
      if (!mounted) return;
      const controller = new AbortController();
      const { signal } = controller;
      setCurrent(controller);

      const settle = (report: () => void) => {
        if (current !== controller) return;
        setCurrent(null);
        report();
      };
      const begin = () =>
        void (async () => run(signal, ...args))().then(
          (value) => settle(() => handlers.onResult?.(value)),
          (error: unknown) => settle(() => handlers.onError?.(error))
        );

      if (!handlers.debounceMs) return begin();
      const timer = setTimeout(begin, handlers.debounceMs);
      signal.addEventListener("abort", () => clearTimeout(timer));
    },
    stop() {
      if (!current) return;
      setCurrent(null);
      handlers.onStopped?.();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isRunning: () => current !== null,
  };
}

/**
 * One owner for an async run. A newer run or an unmount aborts the previous
 * one, and only the current run reaches the handlers, so a superseded run
 * can't write state. StrictMode's remount aborts the first run and the effect
 * that started it starts the second.
 */
export function useLatestRun<A extends unknown[], T>(run: RunFn<A, T>, handlers: RunHandlers<T>): LatestRun<A> {
  const [latest] = useState(() => createLatestRun<A, T>());
  // Layout effects, because they all run before the passive effects that call start().
  useLayoutEffect(() => latest.configure(run, handlers));
  useLayoutEffect(() => latest.mount(), [latest]);
  const running = useSyncExternalStore(latest.subscribe, latest.isRunning, () => false);
  return { start: latest.start, stop: latest.stop, running };
}
