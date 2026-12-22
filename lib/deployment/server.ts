import "server-only";

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { z } from "zod";

import { isLocalBaseURL, type Connection } from "@/lib/connection";
import { ForgeError } from "@/lib/forge-error";

import { LOCAL_ENDPOINTS_ATTRIBUTE, RUN_STORE_ATTRIBUTE } from "./page-policy";

/**
 * A production build may answer strangers, and then fetching the endpoint they
 * name is a way into the operator's own network. Under `next dev` pointing at
 * your own machine IS the feature, and nothing is blocked.
 */
const hosted = process.env.NODE_ENV === "production";

const storeConfig = z.object({
  NEXT_PUBLIC_CONVEX_URL: z.url(),
  BENCHMARK_WRITE_SECRET: z.string().min(32),
});
// The whole environment: Next writes a NEXT_PUBLIC_ variable read by name into the build.
const store = storeConfig.safeParse(process.env).data;

/** One message for every refusal: see assertFetchableBaseURL. */
const UNREACHABLE = "Couldn't verify that endpoint. Check the base URL.";

/**
 * Private, loopback, link-local and other non-routable space. A BlockList
 * compares parsed addresses, because one address has many spellings and
 * `new URL()` picks its own. It also judges an IPv4-mapped IPv6 address by the
 * IPv4 rules.
 */
const NOT_PUBLIC = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (cloud metadata lives here)
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 3], // multicast + reserved
] as const) {
  NOT_PUBLIC.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 96], // unspecified, loopback, IPv4-compatible
  ["64:ff9b::", 96], // NAT64: carries an IPv4 address
  ["64:ff9b:1::", 48], // local-use NAT64
  ["2002::", 16], // 6to4: carries an IPv4 address
  ["fc00::", 7], // unique-local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  NOT_PUBLIC.addSubnet(net, prefix, "ipv6");
}

function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return true; // Not an IP literal at all — caller resolves first.
  return NOT_PUBLIC.check(ip, version === 4 ? "ipv4" : "ipv6");
}

/**
 * Throws when the target isn't fetchable under the current policy. The scheme
 * check runs everywhere (zod's .url() accepts file:/ftp:, neither an
 * OpenAI-compatible endpoint); the private-range check runs only on a hosted
 * deploy. The message is deliberately generic: distinguishing "refused" from
 * "unreachable" would answer questions about the operator's network.
 */
async function assertFetchableBaseURL(baseURL: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new Error("That base URL isn't valid.");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("That base URL isn't valid.");
  }

  if (!hosted) return;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error(UNREACHABLE);
    return;
  }

  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (addresses.length === 0) throw new Error(UNREACHABLE);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(UNREACHABLE);
  }
}

/**
 * A drop-in `fetch` that enforces the SSRF policy on the URL being requested,
 * every time — not just once at save. Two protections the raw fetch lacks:
 *
 *  - re-runs assertFetchableBaseURL on the ACTUAL url, so a connection that was
 *    clean when stored can't be re-pointed at an internal host afterwards, and
 *  - on a hosted deploy, refuses to FOLLOW a redirect: a public host that
 *    passed the check can still answer 3xx -> 169.254.169.254, which is how the
 *    one-shot check at save time gets defeated.
 *
 * Pass it as the `fetch` option to createOpenAICompatible, and use it directly
 * for the verify fetch. Local dev is unguarded on purpose (see
 * assertFetchableBaseURL) — pointing at your own machine is the feature there.
 */
const fetchGuarded: typeof fetch = async (input, init) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  await assertFetchableBaseURL(url);
  return fetch(input, {
    ...init,
    // "error" makes fetch THROW on any 3xx rather than follow it. Gated on a
    // hosted deploy so a local Ollama that legitimately redirects still works.
    redirect: hosted ? "error" : init?.redirect ?? "follow",
  });
};

/**
 * What this server allows. The one answer to "hosted or local": the pages read
 * it from `pageAttributes`, so what they offer and what the routes accept come
 * from the same value. Callers ask a question here and never see the fact
 * itself. No environment variable relaxes it on a production build, because
 * that would be a switch that turns the address guard off.
 */
export const policy = {
  /** Spread on <html> by app/layout.tsx. */
  pageAttributes: { [LOCAL_ENDPOINTS_ATTRIBUTE]: !hosted, ...(store && { [RUN_STORE_ATTRIBUTE]: "" }) },

  /** Where this server stores run records, or null when it doesn't. Never hand it to a page: it holds the write secret. */
  runStore: store ? { url: store.NEXT_PUBLIC_CONVEX_URL, secret: store.BENCHMARK_WRITE_SECRET } : null,

  /** Where a page reads the leaderboard, or null without a store. Reading needs no secret. */
  leaderboardUrl: storeConfig.pick({ NEXT_PUBLIC_CONVEX_URL: true }).safeParse(process.env).data?.NEXT_PUBLIC_CONVEX_URL ?? null,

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
