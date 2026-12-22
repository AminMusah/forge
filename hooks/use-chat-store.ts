import { create } from "zustand";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import { toast } from "sonner";

import { persisted } from "@/lib/persisted";
import type { Chat, ChatMessage, ChatSummary, MessageFile } from "@/lib/types";

// Warn once when storage fills; reset on the next successful write so a user
// who frees space and later fills it again is warned again.
let warnedQuota = false;

function isQuotaError(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED")
  );
}

/**
 * Transcripts are synced into the store on every streamed token — cheap in
 * memory, but serialising every chat to localStorage that often is not.
 *
 * This is a PersistStorage rather than a plain Storage on purpose: zustand's
 * createJSONStorage stringifies BEFORE it reaches the inner Storage, so
 * debouncing there still pays the full JSON.stringify of every chat per token.
 * Holding the object and stringifying inside flush() is what actually batches
 * the work.
 *
 * A trailing-only debounce would never fire mid-stream (tokens arrive faster
 * than `wait` resets it), so `maxWait` guarantees progress, and a pagehide
 * flush is what makes a reload mid-reply keep what arrived.
 */
function debouncedChatStorage(
  wait: number,
  maxWait: number
): PersistStorage<{ chats: Chat[] }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: [string, StorageValue<{ chats: Chat[] }>] | undefined;
  let firstPendingAt: number | undefined;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!pending) return;
    const [name, value] = pending;
    pending = undefined;
    firstPendingAt = undefined;
    try {
      localStorage.setItem(name, JSON.stringify(value));
      // A write went through — if we'd warned about a full store, allow a
      // future fill to warn again.
      warnedQuota = false;
    } catch (error) {
      // Keep the session usable rather than throwing; the in-memory store is
      // still correct, only the write is lost. But a SILENT loss means the user
      // reloads later and finds work gone — so warn once when it's a full store.
      if (isQuotaError(error) && !warnedQuota) {
        warnedQuota = true;
        toast.error("Storage is full — new chats aren't being saved.", {
          description:
            "Delete old chats to free space, or your recent work may be lost on reload.",
          duration: 10000,
        });
      }
    }
  };

  // Started by the first write, because a server render also builds this storage.
  let flushesOnExit = false;
  const flushOnExit = () => {
    if (flushesOnExit) return;
    flushesOnExit = true;
    window.addEventListener("pagehide", flush);
    window.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flush();
    });
  };

  return {
    getItem: (name) => {
      const raw = localStorage.getItem(name);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as StorageValue<{ chats: Chat[] }>;
      } catch {
        // Corrupt payload — start clean rather than wedging hydration.
        return null;
      }
    },
    setItem: (name, value) => {
      flushOnExit();
      pending = [name, value];
      firstPendingAt ??= Date.now();
      // Past the ceiling, write now: a stream would otherwise reset the timer
      // forever and nothing would ever land.
      if (Date.now() - firstPendingAt >= maxWait) {
        flush();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(flush, wait);
    },
    removeItem: (name) => {
      pending = undefined;
      firstPendingAt = undefined;
      clearTimeout(timer);
      timer = undefined;
      localStorage.removeItem(name);
    },
  };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function titleFrom(content: string) {
  const collapsed = content.trim().replace(/\s+/g, " ");
  return collapsed.length > 40
    ? `${collapsed.slice(0, 40).trimEnd()}…`
    : collapsed;
}

interface ChatStore {
  chats: Chat[];
  /**
   * False until localStorage has been read. Views gate on this: chatInstance()
   * seeds an AI SDK Chat from the store, so rendering before rehydration would
   * seed it from an empty store and silently lose the transcript.
   */
  hasHydrated: boolean;
  setHasHydrated: () => void;
  /**
   * Creates a chat from the first user message, pinned to a model; returns its
   * id. `content` is always what the user typed — an attached `file` rides
   * alongside it rather than replacing it, so the title reads the same either way.
   */
  createChat: (content: string, modelId: string, file?: MessageFile) => string;
  /**
   * Create a playground chat seeded with an already-generated version (a shared
   * playground). Unlike createChat it adds the assistant version directly, so the
   * playground opens on that code instead of auto-generating a fresh one.
   */
  createSharedChat: (title: string, modelId: string, code: string) => string;
  /**
   * Creates an empty chat pinned to a model — for "Use in chat", where there is
   * no first message yet. Titled generically until the first message names it
   * (see sendMessage). Returns the new id.
   */
  createEmptyChat: (modelId: string) => string;
  /** Appends a user message, bumps the chat to the top of recents and returns the message. */
  sendMessage: (
    chatId: string,
    content: string,
    file?: MessageFile
  ) => ChatMessage | null;
  /** Replaces a chat's transcript (synced from the AI SDK as tokens arrive). */
  syncMessages: (chatId: string, messages: ChatMessage[]) => boolean;
  /** Re-pins a chat to another model; no recency bump (metadata, not activity). */
  rebindModel: (chatId: string, modelId: string) => boolean;
  renameChat: (id: string, title: string) => boolean;
  deleteChat: (id: string) => boolean;
}

/** Storage is outside the type system: anything that isn't a list of chats starts empty. */
function parseChats(stored: unknown): { chats: Chat[] } {
  const chats = (stored as { chats?: unknown } | null)?.chats;
  return { chats: Array.isArray(chats) ? (chats as Chat[]) : [] };
}

export const useChatStore = create<ChatStore>()(
  persisted(
    (set, get) => ({
      chats: [],
      hasHydrated: false,
      setHasHydrated: () => set({ hasHydrated: true }),

      createChat: (content, modelId, file) => {
        const id = crypto.randomUUID();
        const chat: Chat = {
          id,
          title: titleFrom(content),
          updatedAt: today(),
          modelId,
          messages: [
            {
              id: crypto.randomUUID(),
              role: "user",
              content: content.trim(),
              ...(file ? { file } : {}),
            },
          ],
        };
        set((state) => ({ chats: [chat, ...state.chats] }));
        return id;
      },

      createSharedChat: (title, modelId, code) => {
        const id = crypto.randomUUID();
        const chat: Chat = {
          id,
          title: titleFrom(title),
          updatedAt: today(),
          modelId,
          messages: [
            { id: crypto.randomUUID(), role: "user", content: title },
            { id: crypto.randomUUID(), role: "assistant", content: code },
          ],
        };
        set((state) => ({ chats: [chat, ...state.chats] }));
        return id;
      },

      createEmptyChat: (modelId) => {
        const id = crypto.randomUUID();
        const chat: Chat = {
          id,
          title: "New chat",
          updatedAt: today(),
          modelId,
          messages: [],
        };
        set((state) => ({ chats: [chat, ...state.chats] }));
        return id;
      },

      sendMessage: (chatId, content, file) => {
        const chat = get().chats.find((c) => c.id === chatId);
        if (!chat) return null;
        const message: ChatMessage = {
          id: crypto.randomUUID(),
          role: "user",
          content: content.trim(),
          ...(file ? { file } : {}),
        };
        set((state) => {
          const updated = state.chats.map((c) =>
            c.id === chatId
              ? {
                  ...c,
                  updatedAt: today(),
                  // An eager "Use in chat" chat is born empty with a placeholder
                  // title; its first message is what should name it. Chats made
                  // via createChat already have a message, so this never fires
                  // for them.
                  title: c.messages.length === 0 ? titleFrom(content) : c.title,
                  messages: [...c.messages, message],
                }
              : c
          );
          const target = updated.find((c) => c.id === chatId)!;
          return { chats: [target, ...updated.filter((c) => c.id !== chatId)] };
        });
        return message;
      },

      syncMessages: (chatId, messages) => {
        if (!get().chats.some((c) => c.id === chatId)) return false;
        set((state) => ({
          chats: state.chats.map((c) =>
            c.id === chatId ? { ...c, updatedAt: today(), messages } : c
          ),
        }));
        return true;
      },

      rebindModel: (chatId, modelId) => {
        if (!get().chats.some((chat) => chat.id === chatId)) return false;
        set((state) => ({
          chats: state.chats.map((chat) =>
            chat.id === chatId ? { ...chat, modelId } : chat
          ),
        }));
        return true;
      },

      renameChat: (id, title) => {
        if (!get().chats.some((chat) => chat.id === id)) return false;
        set((state) => ({
          chats: state.chats.map((chat) =>
            chat.id === id ? { ...chat, title } : chat
          ),
        }));
        return true;
      },

      deleteChat: (id) => {
        if (!get().chats.some((chat) => chat.id === id)) return false;
        set((state) => ({
          chats: state.chats.filter((chat) => chat.id !== id),
        }));
        return true;
      },
    }),
    {
      name: "forge-chats",
      version: 1,
      storage: debouncedChatStorage(500, 2000),
      migrate: parseChats,
      parse: parseChats,
      // Chats persist whole, attachments included: an attachment is only ever the
      // text we extracted, and extraction is capped (MAX_ATTACHMENT_CHARS) well
      // under what would threaten the ~5MB quota. Keeping it is what makes a
      // reloaded chat coherent — the file's text IS the question the assistant
      // answered.
      partialize: (state) => ({ chats: state.chats }),
      onRehydrateStorage: () => (state) => state?.setHasHydrated(),
    }
  )
);

const NO_CHATS: ChatSummary[] = [];
const NO_MESSAGES: ChatMessage[] = [];
let listed = NO_CHATS;

/**
 * Hands back the previous array, and each previous summary, until something in
 * them changes. A streamed token replaces state.chats and changes none of it.
 */
function selectChatList({ chats }: ChatStore): ChatSummary[] {
  if (chats.length === 0) return NO_CHATS;
  const next = chats.map(({ id, title, updatedAt, modelId }, i) => {
    const last = listed[i]?.id === id ? listed[i] : listed.find((c) => c.id === id);
    const unchanged = last?.title === title && last.updatedAt === updatedAt && last.modelId === modelId;
    return unchanged ? last : { id, title, updatedAt, modelId };
  });
  if (next.length !== listed.length || next.some((summary, i) => summary !== listed[i])) listed = next;
  return listed;
}

/** Every chat, newest first, without its messages. Streaming a reply doesn't re-render it. */
export function useChatList(): ChatSummary[] {
  return useChatStore(selectChatList);
}

/** One chat's transcript. It re-renders on every token streamed into that chat. */
export function useChatMessages(chatId: string): ChatMessage[] {
  return useChatStore((state) => state.chats.find((c) => c.id === chatId)?.messages ?? NO_MESSAGES);
}
