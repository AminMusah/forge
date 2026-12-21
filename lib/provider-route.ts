import type { ProviderRoutes } from "@/lib/api/routes";
import { serve } from "@/lib/api/server";
import { isLocalBaseURL, parseConnection } from "@/lib/connection";
import {
  assertFetchableBaseURL,
  fetchGuarded,
  isHostedDeploy,
  UNREACHABLE,
} from "@/lib/connection-policy";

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
  const POST = serve(contracts.save, async ({ body, cookies, signal, fail }) => {
    const baseURL = body.baseURL.replace(/\/+$/, "");
    const apiKey = (body.apiKey ?? "").trim();
    const modelId = body.modelId.trim();

    let host: string;
    try {
      host = new URL(baseURL).host;
    } catch {
      return fail("endpoint-refused", "That base URL isn't valid.");
    }

    // A localhost endpoint on a hosted Forge is a dead end: this server can't
    // reach the user's machine, and the local story on a deploy is the in-browser
    // WebGPU model, not the user's own Ollama. Reject it rather than store a
    // connection that can never work. Locally (next dev) it's the intended path.
    if (isLocalBaseURL(baseURL) && isHostedDeploy()) return fail("local-when-hosted");

    // A localhost endpoint is only reachable from the browser, not this server —
    // the client verified it before POSTing, and the model runs client-side too.
    // For a cloud endpoint, catch a bad key or wrong URL HERE, not as a confusing
    // failure on the first message. /models is standard and free; a 404 means the
    // endpoint is reachable but has no catalog (some servers) — a soft pass.
    let models: string[] = [];
    if (!isLocalBaseURL(baseURL)) {
      // Constrain what the server will fetch: reject non-http(s) schemes always,
      // and on a hosted deploy refuse private/loopback/link-local targets, so the
      // route can't be aimed at the operator's own network (SSRF).
      try {
        await assertFetchableBaseURL(baseURL);
      } catch (error) {
        return fail("endpoint-refused", error instanceof Error ? error.message : UNREACHABLE);
      }

      // A hosted deploy answers every verification failure identically: the
      // difference between "unreachable", "key rejected" and "HTTP 500" is a
      // readout of what the host can reach. Locally it's just a useful error.
      const unverified = (message: string) =>
        fail("endpoint-unverified", isHostedDeploy() ? UNREACHABLE : message);

      let res: Response;
      try {
        res = await fetchGuarded(`${baseURL}/models`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal,
        });
      } catch {
        return unverified(`Couldn't reach ${host}. Check the base URL.`);
      }

      if (res.status === 401 || res.status === 403) {
        return unverified(`That key was rejected by ${host}.`);
      }
      // Anything other than OK or a missing-catalog 404 is a real problem.
      if (!res.ok && res.status !== 404) {
        return unverified(`${host} rejected the connection (HTTP ${res.status}).`);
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

    cookies.set(cookieName, JSON.stringify({ baseURL, apiKey, modelId }), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    return { hasProvider: true as const, baseURL, modelId, models };
  });

  const DELETE = serve(contracts.clear, async ({ cookies }) => {
    cookies.delete(cookieName);
    return { hasProvider: false as const };
  });

  return { GET, POST, DELETE };
}
