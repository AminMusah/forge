"use client";

import * as React from "react";
import { ConvexReactClient } from "convex/react";

/** A client that exists while a component uses it, so the socket is open on that page and nowhere else. */
function clientFor(url: string) {
  let client: ConvexReactClient | null = null;
  return {
    current: () => client,
    subscribe(changed: () => void) {
      client = new ConvexReactClient(url);
      changed();
      return () => {
        void client?.close();
        client = null;
      };
    },
  };
}

/** Null on the server and until the page has mounted. */
export function useConvexClient(url: string): ConvexReactClient | null {
  const store = React.useMemo(() => clientFor(url), [url]);
  return React.useSyncExternalStore(store.subscribe, store.current, () => null);
}
