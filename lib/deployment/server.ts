import "server-only";

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import { isLocalBaseURL, type Connection } from "@/lib/connection";
import { UNREACHABLE, assertFetchableBaseURL, fetchGuarded, isHostedDeploy } from "@/lib/connection-policy";
import { ForgeError } from "@/lib/forge-error";

import { LOCAL_ENDPOINTS_ATTRIBUTE } from "./page-policy";

const hosted = isHostedDeploy();

/**
 * What this server allows. The one answer to "hosted or local": the pages read
 * it from `pageAttributes`, so what they offer and what the routes accept come
 * from the same value. Callers ask a question here and never see the fact
 * itself. No environment variable relaxes it on a production build, because
 * that would be a switch that turns the address guard off.
 */
export const policy = {
  /** Spread on <html> by app/layout.tsx. */
  pageAttributes: { [LOCAL_ENDPOINTS_ATTRIBUTE]: !hosted },

  /**
   * The free codegen allowance bounds the operator's bill against anonymous
   * visitors. Run locally, the key is the developer's own and there is nobody
   * to protect.
   */
  metersFreeCodegen: hosted,

  /**
   * Throws the ForgeError to answer when a user's endpoint can't be used here.
   * A localhost endpoint passes unfetched where local endpoints are allowed:
   * only the browser can reach it.
   */
  async assertReachable(baseURL: string): Promise<void> {
    if (isLocalBaseURL(baseURL)) {
      if (hosted) throw new ForgeError("local-when-hosted");
      return;
    }
    try {
      await assertFetchableBaseURL(baseURL);
    } catch (error) {
      throw new ForgeError("endpoint-refused", error instanceof Error ? error.message : UNREACHABLE);
    }
  },

  /** `fetch` for a user's endpoint. It judges every address it is asked for, and hosted it refuses redirects. */
  fetchEndpoint: fetchGuarded,

  /**
   * The failure to answer when an endpoint didn't verify. Hosted, every cause
   * reads the same: the difference between "unreachable", "key rejected" and
   * "HTTP 500" is a readout of what the host can reach.
   */
  verifyFailure(cause: string): ForgeError {
    return new ForgeError("endpoint-unverified", hosted ? UNREACHABLE : cause);
  },

  /** A model on an OpenAI-compatible endpoint, called through the address guard. */
  endpointModel({ baseURL, apiKey, modelId }: Connection, name: string) {
    return createOpenAICompatible({ name, baseURL, apiKey, fetch: fetchGuarded })(modelId);
  },

  /** Attributes for a cookie page JS must not read. Secure except under `next dev`, which serves plain http. */
  privateCookie(maxAgeDays: number) {
    return {
      httpOnly: true,
      secure: hosted,
      sameSite: "strict",
      path: "/",
      maxAge: 60 * 60 * 24 * maxAgeDays,
    } as const;
  },
};
