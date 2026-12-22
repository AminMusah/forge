import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Whether a user-supplied base URL may be fetched BY THIS SERVER.
 *
 * Server-only (node:dns), which is why it isn't in lib/connection.ts — that
 * module is isomorphic and the client imports isLocalBaseURL from it.
 *
 * Gated on a PRODUCTION build, which is what a real deployment is: Forge is
 * hosted at a public URL there, so this provider route becomes a fetch primitive
 * aimed at the operator's internal network from inside their trust boundary.
 * So on a deploy, private/loopback/link-local targets (cloud metadata at
 * 169.254.169.254 especially) are refused, and a localhost provider is rejected
 * because the local story on a deploy is the in-browser WebGPU model, not the
 * user's own Ollama. Running the repo locally (`next dev`) is development, where
 * pointing at your own machine IS the feature and nothing is blocked.
 */
export function isHostedDeploy(): boolean {
  return process.env.NODE_ENV === "production";
}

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

/** One message for every refusal — see assertFetchableBaseURL. */
export const UNREACHABLE = "Couldn't verify that endpoint. Check the base URL.";

/**
 * Throws when the target isn't fetchable under the current policy. The scheme
 * check runs everywhere (zod's .url() accepts file:/ftp:, neither an
 * OpenAI-compatible endpoint); the private-range check runs only on a hosted
 * deploy. The message is deliberately generic: distinguishing "refused" from
 * "unreachable" would answer questions about the operator's network.
 */
export async function assertFetchableBaseURL(baseURL: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new Error("That base URL isn't valid.");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("That base URL isn't valid.");
  }

  if (!isHostedDeploy()) return;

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
export const fetchGuarded: typeof fetch = async (input, init) => {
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
    redirect: isHostedDeploy() ? "error" : init?.redirect ?? "follow",
  });
};
