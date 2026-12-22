import { create } from "zustand";

import { callApi } from "@/lib/api/client";
import type { ProviderRoutes } from "@/lib/api/routes";
import { isLocalBaseURL } from "@/lib/connection";
import { verifyLocalConnection } from "@/lib/deployment/client";
import { DETACHED } from "@/lib/lifetime";

/**
 * A BYO connection as the client sees it. The apiKey lives in an httpOnly cookie
 * the browser can't read, so the store asks the server whether one is set and
 * gets back only the NON-secret fields — enough to show what's configured and
 * prefill the form, without ever echoing the key back.
 *
 * Chat and codegen each get a store from this factory. They are the same
 * plumbing pointed at a different endpoint: same credential shape, same httpOnly
 * discipline, same split over who verifies a local endpoint. If they ever need
 * to differ, that's the signal to pull them apart again rather than to grow a
 * flag here.
 */
export interface ProviderStore {
  /** Null until checked — the cookie is httpOnly, so we must ask the server. */
  hasProvider: boolean | null;
  baseURL: string | null;
  modelId: string | null;
  /** Model ids from the provider's /models catalog, fetched during save(). */
  models: string[];
  refresh: () => Promise<void>;
  save: (conn: {
    baseURL: string;
    apiKey: string;
    modelId: string;
  }) => Promise<void>;
  clear: () => Promise<void>;
}

// A credential call finishes even if the panel that started it closes.
export function createProviderStore(routes: ProviderRoutes) {
  return create<ProviderStore>((set) => ({
    hasProvider: null,
    baseURL: null,
    modelId: null,
    models: [],
    refresh: async () => {
      const r = await callApi(routes.status, undefined, { signal: DETACHED });
      if (!r.ok || !r.value.hasProvider) {
        set({ hasProvider: false });
        return;
      }
      set({ hasProvider: true, baseURL: r.value.baseURL, modelId: r.value.modelId });
    },
    save: async (conn) => {
      // A hosted server can't reach the user's localhost, so verify a local
      // endpoint here in the browser; the server route skips its own check for it.
      if (isLocalBaseURL(conn.baseURL)) {
        await verifyLocalConnection(conn.baseURL, conn.apiKey);
      }
      const r = await callApi(routes.save, conn, { signal: DETACHED });
      if (!r.ok) throw r.error;
      set({
        hasProvider: true,
        baseURL: conn.baseURL,
        modelId: conn.modelId,
        models: r.value.models,
      });
    },
    clear: async () => {
      await callApi(routes.clear, undefined, { signal: DETACHED });
      set({ hasProvider: false, baseURL: null, modelId: null, models: [] });
    },
  }));
}
