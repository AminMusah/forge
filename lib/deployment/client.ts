import { useSyncExternalStore } from "react";

import { isLocalBaseURL } from "@/lib/connection";
import { ForgeError, classify } from "@/lib/forge-error";

import { LOCAL_ENDPOINTS_ATTRIBUTE, RUN_STORE_ATTRIBUTE } from "./page-policy";

/**
 * Whether a localhost endpoint works from this page. Both halves are needed.
 * The server refuses to save one unless its policy allows it, and a page that
 * isn't on loopback is blocked by the browser: Private Network Access refuses
 * public to private requests, and https can't call http.
 */
function localEndpointsWork(): boolean {
  return (
    document.documentElement.getAttribute(LOCAL_ENDPOINTS_ATTRIBUTE) === "true" &&
    isLocalBaseURL(window.location.origin)
  );
}

const never = () => () => {};

/** Whether to offer localhost endpoints (Ollama). False until the page has hydrated. */
export function useLocalEndpoints(): boolean {
  return useSyncExternalStore(never, localEndpointsWork, () => false);
}

/** Whether the server this page came from stores run records. Browser only. */
export const serverStoresRuns = (): boolean => document.documentElement.hasAttribute(RUN_STORE_ATTRIBUTE);

/**
 * A model on the user's own localhost endpoint, called straight from the page:
 * no server can reach it, and a keyless endpoint has nothing to protect. The
 * provider SDK loads here because most visitors never take this path.
 */
export async function localModel(baseURL: string, modelId: string) {
  const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
  // The endpoint ignores auth; a placeholder satisfies clients that always attach a bearer.
  return createOpenAICompatible({ name: "local", baseURL, apiKey: "local" })(modelId);
}

/** A failed call to a localhost endpoint, as a ForgeError. */
export function localFailure(error: unknown): ForgeError {
  const failure = classify(error, "local-endpoint");
  // "Is Ollama running?" would send the user off to fix something that isn't
  // broken (6e14514).
  if (failure.code === "local-unreachable" && !localEndpointsWork()) {
    return new ForgeError("local-when-hosted", failure.detail);
  }
  return failure;
}

/**
 * List the models an OpenAI-compatible endpoint has, from the browser. Used to
 * populate the model picker for LOCAL (Ollama) endpoints — the server can't
 * reach the user's localhost, but the browser can, and CORS is open there.
 * Returns [] on any failure (the field falls back to free-text).
 */
export async function listLocalModels(
  baseURL: string,
  apiKey: string,
  signal: AbortSignal
): Promise<string[]> {
  try {
    const res = await fetch(`${baseURL.replace(/\/+$/, "")}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal,
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: { id?: string }[] };
    return (body.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

/**
 * Verify a LOCAL connection FROM THE BROWSER. A hosted server can't reach the
 * user's localhost, so localhost endpoints are verified (and later called)
 * client-side. Same checks the server route runs for cloud endpoints. Throws a
 * friendly error when unreachable or the key is rejected.
 */
export async function verifyLocalConnection(
  baseURL: string,
  apiKey: string
): Promise<void> {
  let host: string;
  try {
    host = new URL(baseURL).host;
  } catch {
    throw new Error("That base URL isn't valid.");
  }
  // Refuse before fetching: the generic failure below would blame the user's
  // Ollama setup for something no amount of OLLAMA_ORIGINS can fix. The server
  // refuses this too, but this check runs first.
  if (!localEndpointsWork()) throw new ForgeError("local-when-hosted");
  let res: Response;
  try {
    res = await fetch(`${baseURL.replace(/\/+$/, "")}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    });
  } catch {
    throw new Error(
      `Couldn't reach ${host}. Is the local server running, with this origin allowed (e.g. OLLAMA_ORIGINS)?`
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`That key was rejected by ${host}.`);
  }
  if (!res.ok && res.status !== 404) {
    throw new Error(`${host} rejected the connection (HTTP ${res.status}).`);
  }
}

/**
 * A device other than WebGPU for the model worker, so a check can run a model
 * on a machine with no GPU: `?forge-device=wasm` on the page URL. The build
 * inlines NODE_ENV, so a production bundle never reads the URL.
 */
export function deviceOverride(): "wasm" | undefined {
  if (process.env.NODE_ENV === "production") return undefined;
  return new URLSearchParams(window.location.search).get("forge-device") === "wasm" ? "wasm" : undefined;
}
