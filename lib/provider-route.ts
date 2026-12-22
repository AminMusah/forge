import type { ProviderRoutes } from "@/lib/api/routes";
import { serve } from "@/lib/api/server";
import { isLocalBaseURL, parseConnection } from "@/lib/connection";
import { policy } from "@/lib/deployment/server";

/**
 * The BYO-connection endpoint, shared by chat and codegen. Both hold the same
 * `{ baseURL, apiKey, modelId }` in an httpOnly cookie so the key never reaches
 * browser JS, both report back only the non-secret fields, and both verify a
 * cloud endpoint the same way. They differ in one thing: which cookie they own.
 *
 * Server-only — lib/api/server imports next/headers, which is why it lives
 * here rather than in lib/connection.ts, which is isomorphic on purpose.
 */
export function providerRoute(cookieName: string, contracts: ProviderRoutes) {
  const GET = serve(contracts.status, async ({ cookies }) => {
    const conn = parseConnection(cookies.get(cookieName)?.value);
    return conn
      ? { hasProvider: true as const, baseURL: conn.baseURL, modelId: conn.modelId }
      : { hasProvider: false as const };
  });

  /** Verifies the connection against `GET {baseURL}/models`, then stores it. */
  const POST = serve(contracts.save, async ({ body, cookies, signal }) => {
    const baseURL = body.baseURL.replace(/\/+$/, "");
    const apiKey = (body.apiKey ?? "").trim();
    const modelId = body.modelId.trim();

    await policy.assertReachable(baseURL);

    // A localhost endpoint is only reachable from the browser, not this server —
    // the client verified it before POSTing, and the model runs client-side too.
    // For a cloud endpoint, catch a bad key or wrong URL HERE, not as a confusing
    // failure on the first message. /models is standard and free; a 404 means the
    // endpoint is reachable but has no catalog (some servers) — a soft pass.
    let models: string[] = [];
    if (!isLocalBaseURL(baseURL)) {
      const { host } = new URL(baseURL);
      let res: Response;
      try {
        res = await policy.fetchEndpoint(`${baseURL}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal,
        });
      } catch {
        throw policy.verifyFailure(`Couldn't reach ${host}. Check the base URL.`);
      }

      if (res.status === 401 || res.status === 403) {
        throw policy.verifyFailure(`That key was rejected by ${host}.`);
      }
      // Anything other than OK or a missing-catalog 404 is a real problem.
      if (!res.ok && res.status !== 404) {
        throw policy.verifyFailure(`${host} rejected the connection (HTTP ${res.status}).`);
      }

      // The verify fetch already hit /models — reuse its body to hand the client
      // a real catalog for the model-id field, instead of discarding it. A 404
      // (no catalog) or an unparseable body just yields an empty list.
      if (res.ok) {
        try {
          const catalog = (await res.json()) as { data?: { id?: string }[] };
          models = (catalog.data ?? [])
            .map((m) => m.id)
            .filter((id): id is string => typeof id === "string");
        } catch {
          // Non-JSON catalog — leave models empty, the field falls back to free text.
        }
      }
    }

    cookies.set(cookieName, JSON.stringify({ baseURL, apiKey, modelId }), policy.privateCookie(30));

    return { hasProvider: true as const, baseURL, modelId, models };
  });

  const DELETE = serve(contracts.clear, async ({ cookies }) => {
    cookies.delete(cookieName);
    return { hasProvider: false as const };
  });

  return { GET, POST, DELETE };
}
