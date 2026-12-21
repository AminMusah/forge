import { create } from "zustand";

import { api } from "@/lib/api/client";
import { DETACHED } from "@/lib/browser-models";

interface TokenStore {
  /** Null until checked — the cookie is httpOnly, so we must ask the server. */
  hasToken: boolean | null;
  refresh: () => Promise<void>;
  save: (token: string) => Promise<void>;
  clear: () => Promise<void>;
}

// A credential call finishes even if the panel that started it closes.
export const useTokenStore = create<TokenStore>((set) => ({
  hasToken: null,
  refresh: async () => {
    const r = await api.token.status({ signal: DETACHED });
    set({ hasToken: r.ok && r.value.hasToken });
  },
  save: async (token) => {
    const r = await api.token.save({ token }, { signal: DETACHED });
    if (!r.ok) throw r.error;
    set({ hasToken: true });
  },
  clear: async () => {
    await api.token.clear({ signal: DETACHED });
    set({ hasToken: false });
  },
}));
