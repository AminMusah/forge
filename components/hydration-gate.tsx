"use client";

import * as React from "react";

import { useChatStore } from "@/hooks/use-chat-store";
import { rehydrateModelStore } from "@/hooks/use-model-store";
import { rehydrateOwnBenchmarks } from "@/hooks/use-own-benchmark-store";
import { rehydrateRunSharing } from "@/hooks/use-run-sharing-store";
import { rehydrateShares } from "@/hooks/use-share-store";

/**
 * These stores skip automatic hydration so the server's empty render can't
 * disagree with the client's stored data. Trigger it once, here, on mount;
 * views gate their own rendering on the stores' hasHydrated flag.
 */
export function HydrationGate() {
  React.useEffect(() => {
    void rehydrateModelStore();
    void useChatStore.persist.rehydrate();
    rehydrateRunSharing();
    rehydrateOwnBenchmarks();
    rehydrateShares();
  }, []);

  return null;
}
