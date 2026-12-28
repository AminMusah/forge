import { Chat } from "@ai-sdk/react";
import { DefaultChatTransport, type ChatTransport, type UIMessage } from "ai";
import { toast } from "sonner";

import { useChatProviderStore } from "@/hooks/use-chat-provider-store";
import { useChatStore } from "@/hooks/use-chat-store";
import { useModal } from "@/hooks/use-modal-store";
import { markReasoning, modelById } from "@/hooks/use-model-store";
import { useTokenStore } from "@/hooks/use-token-store";
import { streamFetch } from "@/lib/api/client";
import { routes, type RequestOf } from "@/lib/api/routes";
import { composeWithFile } from "@/lib/attachments";
import { isLocalModel, loadSpecFor } from "@/lib/browser-models";
import { BrowserTransport } from "@/lib/browser-transport";
import { ForgeError } from "@/lib/forge-error";
import { LocalChatTransport } from "@/lib/local-chat-transport";
import { splitLeakedReasoning } from "@/lib/reasoning";
import { selectTransport, type TransportKind } from "@/lib/transport-kind";
import type { ChatMessage, MessageFile } from "@/lib/types";

/**
 * A conversation is one chat's turn lifecycle: sending, streaming, stopping,
 * regenerating — and every store write those cause. It owns the AI SDK Chat
 * instance (kept outside React so streams survive navigation), the transcript
 * sync, the reasoning-learning rule, and the retry-once-a-token-arrives queue.
 *
 * Callers never see UIMessage, the Chat instance, or the message conversion.
 * The chat store keeps what a turn doesn't cause: titles, recency, rename,
 * delete.
 *
 * A chat has ONE instance for as long as it exists, and the instance looks its
 * transport up for each message. useChat listens to an instance's messages by
 * its id, so a second instance for the same chat streams unheard: the reply
 * stays on "Thinking…" until it ends.
 */
const conversations = new Map<string, Chat<UIMessage>>();

/** Chats whose model was switched mid-reply, until that reply has stopped. */
const switchedMidReply = new Set<string>();

/** Turns that failed for want of a token, resent once one is added. */
const awaitingToken = new Set<string>();

/**
 * Store → model. An attachment is inlined into the text part rather than emitted
 * as a file part: every chat model here is text-generation, and a file part would
 * reach three transports that would each have to decide what to do with a
 * text/plain data URL. Inlining means none of them ever sees a file.
 *
 * The composed text is therefore what the MODEL reads, never what the view
 * renders — see syncTranscript for why that stays true.
 */
function toUIMessages(messages: ChatMessage[]): UIMessage[] {
  return messages.map((m) => ({
    id: m.id,
    role: m.role,
    parts: [
      ...(m.reasoning
        ? [{ type: "reasoning" as const, text: m.reasoning }]
        : []),
      ...(m.content
        ? [
            {
              type: "text" as const,
              text: m.file ? composeWithFile(m.content, m.file) : m.content,
            },
          ]
        : []),
    ],
  }));
}

/** Flattens UI messages (parts) into the store's plain-text shape. */
function toChatMessages(messages: UIMessage[]): ChatMessage[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      const text = m.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
      const reasoning = m.parts
        .map((part) => (part.type === "reasoning" ? part.text : ""))
        .join("");

      // A user message's text here may be the file-composed form (toUIMessages),
      // so it is NOT authoritative — syncTranscript keeps the stored original.
      if (m.role !== "assistant") {
        return {
          id: m.id,
          role: m.role as ChatMessage["role"],
          content: text,
        };
      }
      // Reasoning parts from the server win; otherwise look for a leak.
      const split = reasoning
        ? { content: text, reasoning }
        : splitLeakedReasoning(text);
      return {
        id: m.id,
        role: "assistant" as const,
        content: split.content,
        reasoning: split.reasoning || undefined,
      };
    });
}

const modelIdOf = (chatId: string) =>
  useChatStore.getState().chats.find((c) => c.id === chatId)?.modelId;

/**
 * What answers a chat's next message, decided when it is sent. The model can be
 * re-pinned, and the provider is fetched after mount (its key is httpOnly, so
 * only the server knows it's set), so an earlier answer goes stale.
 *
 * This serves CHAT (text-generation) only. Every other task runs in a generated
 * PlaygroundView, which reaches the model through the forge bridge.
 */
function transportFor(chatId: string): { kind: TransportKind; transport: ChatTransport<UIMessage> } {
  const modelId = modelIdOf(chatId);
  // A BYO-chat model is synthetic (derived from the chat connection), and
  // modelById matches it even when the connection has since been re-pointed.
  const model = modelById(modelId);
  // Anything else would send a conversation the user kept on this device to a server.
  if (modelId && isLocalModel(modelId) && !model) throw new ForgeError("model-removed");
  const kind = selectTransport(model, useChatProviderStore.getState().baseURL, modelId);

  // `model &&` narrows for the compiler; selectTransport only answers
  // "browser" for a model it was given.
  if (model && kind === "browser") return { kind, transport: new BrowserTransport(loadSpecFor(model)) };
  if (kind === "local") return { kind, transport: new LocalChatTransport(model?.reasoning === true) };
  if (kind === "byo") {
    return {
      kind,
      transport: new DefaultChatTransport<UIMessage>({
        api: routes.chatByo.path,
        fetch: streamFetch,
        prepareSendMessagesRequest: ({ messages, body }) => ({
          body: { ...body, messages, reasoning: model?.reasoning } satisfies RequestOf<typeof routes.chatByo>,
        }),
      }),
    };
  }
  return {
    kind,
    transport: new DefaultChatTransport<UIMessage>({
      api: routes.chat.path,
      fetch: streamFetch,
      prepareSendMessagesRequest: ({ messages, body }) => {
        if (!modelId) throw new ForgeError("invalid-request", "This chat has no model.");
        return {
          body: {
            ...body,
            messages,
            modelId,
            provider: model?.provider,
            reasoning: model?.reasoning,
          } satisfies RequestOf<typeof routes.chat>,
        };
      },
    }),
  };
}

/**
 * The live Chat instance for a chat, created on first use and seeded from the
 * stored transcript. Module-private in spirit — only useConversation should
 * reach for it, so views never handle UIMessage or the instance itself.
 */
export function conversationOf(chatId: string): Chat<UIMessage> {
  const existing = conversations.get(chatId);
  if (existing) return existing;

  let answeredBy: TransportKind | undefined;
  const stored = useChatStore.getState().chats.find((c) => c.id === chatId);
  const instance = new Chat<UIMessage>({
    id: chatId,
    messages: toUIMessages(stored?.messages ?? []),
    transport: {
      sendMessages: (options) => {
        const { kind, transport } = transportFor(chatId);
        // This request answers the waiting turn, or the user has moved past it.
        awaitingToken.delete(chatId);
        answeredBy = kind;
        return transport.sendMessages(options);
      },
      // No transport keeps a stream to come back to.
      reconnectToStream: async () => null,
    },
    onFinish: ({ message, isAbort, isError }) => {
      // The half-written reply answers a question the user has just re-aimed at
      // another model, with nothing to mark it as cut off. Dropped here and not
      // when the switch happens, because tokens can still land until now.
      if (switchedMidReply.delete(chatId) && instance.lastMessage?.id === message.id) {
        instance.messages = instance.messages.slice(0, -1);
      }

      const messages = transcriptOf(chatId, instance.messages);
      const last = messages.at(-1);

      // Reasoning that leaked into the text means the server didn't know this
      // model reasons — flag it so the next turn extracts it properly.
      const modelId = modelIdOf(chatId);
      if (modelId && last?.role === "assistant" && last.reasoning) {
        markReasoning(modelId);
      }

      // Router failures that end the stream WITHOUT an error event leave no
      // assistant text behind — an empty reply is the only symptom, and only the
      // HF router does this. Other transports, and a router request that failed
      // outright, already reported through onError: no second toast for them.
      if (
        answeredBy === "hf-router" &&
        !isAbort &&
        !isError &&
        (last?.role !== "assistant" || !last.content)
      ) {
        toast.error("The model returned no response", {
          description: "Try sending again, or pick a different model.",
        });
      }

      syncTranscript(chatId, messages);
    },
    onError: (error) => {
      // A missing token is the one failure with an obvious next step: prompt
      // for it, remember the turn, and resend it once the token lands. The
      // refresh shows the panel the cookie is gone.
      if (error instanceof ForgeError && error.code === "needs-token") {
        awaitingToken.add(chatId);
        void useTokenStore.getState().refresh();
        useModal.getState().onOpen("providers");
        return;
      }
      toast.error("Reply failed", { description: error.message });
    },
  });

  conversations.set(chatId, instance);
  return instance;
}

/**
 * The transcript as the view and the store should both see it: assistant turns
 * from the SDK, user turns from the STORE.
 *
 * A user turn's SDK copy is the form built for the MODEL — the file's text
 * inlined by toUIMessages, the MessageFile itself gone. Rendering that would
 * show the user their own prompt payload instead of what they typed, and
 * persisting it would make that permanent. The store is where user turns are
 * authored (sendToConversation writes one before submitting), so it wins.
 * Matching by id keeps regenerate's truncation working: a turn the SDK has
 * dropped is simply not in the list to restore.
 */
export function transcriptOf(
  chatId: string,
  messages: UIMessage[]
): ChatMessage[] {
  const stored = useChatStore.getState().chats.find((c) => c.id === chatId);
  const authored = new Map(
    stored?.messages.filter((m) => m.role === "user").map((m) => [m.id, m])
  );
  return toChatMessages(messages).map((m) =>
    m.role === "user" ? (authored.get(m.id) ?? m) : m
  );
}

/**
 * Records the transcript as it streams, so a reload mid-reply keeps what
 * arrived. The store write is cheap; its localStorage flush is debounced.
 */
export function syncTranscript(chatId: string, messages: ChatMessage[]) {
  useChatStore.getState().syncMessages(chatId, messages);
}

/**
 * Creates a chat from its first message and sends it — one verb, so callers
 * don't have to know that the store must hold the message before the
 * instance can submit it.
 */
export function startConversation(
  text: string,
  modelId: string,
  file?: MessageFile
): string {
  const chatId = useChatStore.getState().createChat(text, modelId, file);
  // The instance seeds from the store, which now holds the user message; a
  // no-arg send submits exactly that — composed with the file by toUIMessages.
  void conversationOf(chatId).sendMessage();
  return chatId;
}

/** Sends a message in an existing conversation. */
export function sendToConversation(
  chatId: string,
  text: string,
  file?: MessageFile
) {
  const instance = conversationOf(chatId);
  const message = useChatStore.getState().sendMessage(chatId, text, file);
  // Under the store's id, or transcriptOf can't find what the user typed.
  if (message) void instance.sendMessage(toUIMessages([message])[0]);
}

/**
 * Re-pins a chat to another model. The next message finds the new model's
 * transport by itself; a reply still being written by the old one is stopped.
 */
export function rebindConversation(chatId: string, modelId: string) {
  if (!useChatStore.getState().rebindModel(chatId, modelId)) return;
  const instance = conversations.get(chatId);
  if (instance?.status !== "streaming" && instance?.status !== "submitted") return;
  switchedMidReply.add(chatId);
  void instance.stop();
}

/**
 * Re-sends every turn that failed because no token was set. The user message
 * is still on the instance, so a no-arg send resubmits it.
 */
export function retryPendingConversations() {
  for (const chatId of awaitingToken) {
    void conversations.get(chatId)?.sendMessage();
  }
  awaitingToken.clear();
}

/** Stops any in-flight stream and forgets the conversation, because its chat was deleted. */
export function evictConversation(chatId: string) {
  void conversations.get(chatId)?.stop();
  conversations.delete(chatId);
}
