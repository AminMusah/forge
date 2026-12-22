import { z } from "zod";

import { RUN_STORE_ATTRIBUTE } from "@/lib/benchmark/page-attribute";

const storeConfig = z.object({
  NEXT_PUBLIC_CONVEX_URL: z.url(),
  BENCHMARK_WRITE_SECRET: z.string().min(32),
});

/** Where this server stores run records, or null when it doesn't. Server only: it holds the write secret. */
export function runStore() {
  // The whole environment: Next writes a NEXT_PUBLIC_ variable read by name into the build.
  const { data } = storeConfig.safeParse(process.env);
  return data ? { url: data.NEXT_PUBLIC_CONVEX_URL, secret: data.BENCHMARK_WRITE_SECRET } : null;
}

/** Where a page reads the leaderboard, or null without a store. Reading needs no secret. */
export const leaderboardUrl = (): string | null => storeConfig.pick({ NEXT_PUBLIC_CONVEX_URL: true }).safeParse(process.env).data?.NEXT_PUBLIC_CONVEX_URL ?? null;

/** Spread on <html> by app/layout.tsx, so a page of a Forge without a store never asks about one. */
export const runStoreAttributes = () => (runStore() ? { [RUN_STORE_ATTRIBUTE]: "" } : {});
