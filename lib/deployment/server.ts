import "server-only";

import { isHostedDeploy } from "@/lib/connection-policy";

import { LOCAL_ENDPOINTS_ATTRIBUTE } from "./page-policy";

const hosted = isHostedDeploy();

/**
 * What this server allows. The one answer to "hosted or local": the pages read
 * it from `pageAttributes`, so what they offer and what the routes accept come
 * from the same value.
 */
export const policy = {
  /** Spread on <html> by app/layout.tsx. */
  pageAttributes: { [LOCAL_ENDPOINTS_ATTRIBUTE]: !hosted },
} as const;
