import { create } from "zustand";
import { z } from "zod";

import { useChatStore } from "@/hooks/use-chat-store";
import { persisted } from "@/lib/persisted";
import type { Published } from "@/lib/sharing/publish";
import type { Chat, Model } from "@/lib/types";

/** Which of the user's own models are on Hugging Face, and what was published last. */
export interface Share extends Published {
  /** The saved copy that was published. The model has another once its files are replaced. */
  filesId: string;
  /** The page that was published: its chat, and which version of it. */
  chatId?: string;
  versionId?: string;
}

interface Shares {
  /** By the local model's id. */
  shares: Record<string, Share>;
}

const shareSchema = z.object({ repo: z.string(), revision: z.string(), paths: z.array(z.string()), filesId: z.string(), chatId: z.string().optional(), versionId: z.string().optional() });

function parse(stored: unknown): Shares {
  const { shares } = (stored ?? {}) as { shares?: unknown };
  return {
    shares: Object.fromEntries(
      Object.entries(shares ?? {}).flatMap(([id, value]) => {
        const share = shareSchema.safeParse(value);
        return share.success ? [[id, share.data]] : [];
      })
    ),
  };
}

const useShareStore = create<Shares>()(
  persisted<Shares, Shares>(() => ({ shares: {} }), {
    name: "forge-shares",
    version: 1,
    partialize: ({ shares }) => ({ shares }),
    migrate: parse,
    parse,
  })
);

/** HydrationGate calls this once, on mount. */
export function rehydrateShares(): void {
  // zustand leaves `persist` out when the browser has no storage at all.
  void (useShareStore as { persist?: (typeof useShareStore)["persist"] }).persist?.rehydrate();
}

export function useShare(modelId: string): Share | undefined {
  return useShareStore(({ shares }) => shares[modelId]);
}

/** For code outside a component. */
export const shareOf = (modelId: string): Share | undefined => useShareStore.getState().shares[modelId];

/** The newest version of a playground's page. */
export const latestVersion = (chat: Chat | undefined) => chat?.messages.findLast(({ role }) => role === "assistant");

/** Whether this device's copy of a shared model, or of its page, has changed since it was published. */
export function useIsNewerThanShared(model: Model): boolean {
  const share = useShare(model.id);
  const versionId = useChatStore(({ chats }) => latestVersion(chats.find(({ id }) => id === share?.chatId))?.id);
  if (!share) return false;
  return share.filesId !== model.filesId || (versionId !== undefined && versionId !== share.versionId);
}

export function rememberShare(modelId: string, share: Share): void {
  useShareStore.setState(({ shares }) => ({ shares: { ...shares, [modelId]: share } }));
}

export function forgetShare(modelId: string): void {
  useShareStore.setState(({ shares }) => ({ shares: Object.fromEntries(Object.entries(shares).filter(([id]) => id !== modelId)) }));
}
