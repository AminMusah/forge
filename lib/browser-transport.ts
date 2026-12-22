import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";

import { useModelLoadStore } from "@/hooks/use-model-load-store";
import { useModelPerfStore } from "@/hooks/use-model-perf-store";
import { generate, type ChatTurn, type LoadSpec } from "@/lib/browser-models";
import { DETACHED } from "@/lib/lifetime";

const setStatus = (status: string | null) =>
  useModelLoadStore.getState().setStatus(status);

/**
 * Makes a model running on the user's own GPU look exactly like the chat API.
 * Because it satisfies the AI SDK's ChatTransport, everything downstream —
 * per-token persistence, stop, regenerate, the reasoning split, the message
 * list — works unchanged: the Conversation module never learns where the
 * tokens came from.
 */

function toChatTurns(messages: UIMessage[]): ChatTurn[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => ({
      role: m.role as ChatTurn["role"],
      content: m.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .join(""),
    }))
    .filter((m) => m.content);
}

export class BrowserTransport implements ChatTransport<UIMessage> {
  constructor(private readonly spec: LoadSpec) {}

  async sendMessages({
    messages,
    abortSignal,
  }: Parameters<ChatTransport<UIMessage>["sendMessages"]>[0]): Promise<
    ReadableStream<UIMessageChunk>
  > {
    const { spec } = this;

    return new ReadableStream<UIMessageChunk>({
      start(controller) {
        const answerId = crypto.randomUUID();
        let answerOpen = false;

        controller.enqueue({ type: "start" });
        controller.enqueue({ type: "start-step" });

        generate(spec, toChatTurns(messages), {
          // The AI SDK passes its Chat's stop signal; a caller without one owns nothing to cancel.
          signal: abortSignal ?? DETACHED,
          // Transient UI state — never conversation content. Putting it in
          // the transcript re-ran persistence and markdown parsing on every
          // one of hundreds of callbacks.
          onProgress: setStatus,
          onToken: (delta) => {
            setStatus(null);
            if (!answerOpen) {
              controller.enqueue({ type: "text-start", id: answerId });
              answerOpen = true;
            }
            controller.enqueue({ type: "text-delta", id: answerId, delta });
          },
          onStats: (stats) => useModelPerfStore.getState().setStats(spec.modelId, stats),
        })
          .then(() => {
            setStatus(null);
            if (answerOpen)
              controller.enqueue({ type: "text-end", id: answerId });
            controller.enqueue({ type: "finish" });
            controller.close();
          })
          .catch((error: unknown) => {
            setStatus(null);
            controller.error(
              error instanceof Error ? error : new Error(String(error))
            );
          });
      },
    });
  }

  /** Nothing to reconnect to — the stream never left the browser. */
  async reconnectToStream(): Promise<ReadableStream<UIMessageChunk> | null> {
    return null;
  }
}
