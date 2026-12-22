"use client";

import * as React from "react";
import { ArrowsRotate } from "reicon-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useChatStore } from "@/hooks/use-chat-store";
import { useModelStore } from "@/hooks/use-model-store";
import { installPlaygroundBridge } from "@/lib/playground/bridge";
import { requestPlayground } from "@/lib/playground/codegen-client";
import { compilePlayground } from "@/lib/playground/compile";
import { buildPlaygroundSrcdoc } from "@/lib/playground/iframe";
import { DEFAULT_DTYPE } from "@/lib/model-cache";
import type { ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * The generated-playground surface, and the whole point of the pivot: instead of
 * a hand-built view per task, ONE component hosts a UI the agent writes from the
 * task's descriptor. A playground IS a Chat — user turns are the request/modify
 * prompts, assistant turns are generated UI versions — so recents, search,
 * rename, delete and persistence all come from the store unchanged.
 *
 * The generated code is kilobytes of text, so it persists in the store and a
 * playground survives a reload (unlike the audio surfaces, whose bytes we strip).
 *
 * Only mounted once the chat store has hydrated — see ChatPage.
 */
const MAX_FIX = 2;

const message = (role: ChatMessage["role"], content: string): ChatMessage => ({
  id: crypto.randomUUID(),
  role,
  content,
});

export function PlaygroundView({ chatId }: { chatId: string }) {
  const exists = useChatStore((s) => s.chats.some((c) => c.id === chatId));
  const modelId = useChatStore(
    (s) => s.chats.find((c) => c.id === chatId)?.modelId
  );
  const messages = useChatStore(
    (s) => s.chats.find((c) => c.id === chatId)?.messages ?? EMPTY
  );

  const model = useModelStore((s) => s.models.find((m) => m.id === modelId));

  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const compiled = React.useRef(new Map<string, string>());
  const startedRef = React.useRef(false);
  const abortRef = React.useRef<AbortController | null>(null);

  const [current, setCurrent] = React.useState<string | null>(null);
  const [srcdoc, setSrcdoc] = React.useState<string | null>(null);
  const [instruction, setInstruction] = React.useState("");
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const versions = React.useMemo(
    () => messages.filter((m) => m.role === "assistant"),
    [messages]
  );
  const firstRequest = messages.find((m) => m.role === "user")?.content ?? "";

  // Keep the model chip describing this chat.
  React.useEffect(() => {
    const { models, setModel } = useModelStore.getState();
    const m = models.find((x) => x.id === modelId);
    if (m) setModel(m);
  }, [modelId]);

  /** Append turns to the chat — the store gives recency, search and persistence. */
  const appendTurns = React.useCallback(
    (turns: ChatMessage[]) => {
      const chat = useChatStore.getState().chats.find((c) => c.id === chatId);
      if (!chat) return;
      useChatStore.getState().syncMessages(chatId, [...chat.messages, ...turns]);
    },
    [chatId]
  );

  /** Compile; on failure, feed the error back to the model up to MAX_FIX times. */
  const settle = React.useCallback(
    async (task: string, fresh: string, signal: AbortSignal): Promise<string> => {
      let code = fresh;
      for (let attempt = 0; ; attempt++) {
        try {
          setStatus(attempt ? `Compiling fix ${attempt}/${MAX_FIX}…` : "Compiling…");
          await compilePlayground(code); // throws on failure
          return code;
        } catch (compileError) {
          const msg =
            compileError instanceof Error ? compileError.message : String(compileError);
          if (attempt >= MAX_FIX) throw new Error(`Still failing after ${MAX_FIX} fixes: ${msg}`);
          setStatus(`Auto-fixing compile error (${attempt + 1}/${MAX_FIX})…`);
          code = await requestPlayground(
            {
              task,
              previousCode: code,
              instruction: `The code failed to compile with this error:\n${msg}\n\nReturn the corrected full file.`,
            },
            signal
          );
        }
      }
    },
    []
  );

  const run = React.useCallback(
    async (
      body: Parameters<typeof requestPlayground>[0],
      userTurn: string | null
    ) => {
      if (!model) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      setError(null);
      try {
        setStatus("Generating…");
        const fresh = await requestPlayground(body, controller.signal);
        const code = await settle(model.task, fresh, controller.signal);
        const assistant = message("assistant", code);
        appendTurns(
          userTurn ? [message("user", userTurn), assistant] : [assistant]
        );
        setCurrent(assistant.id);
      } catch (e) {
        // Stop leaves the previous version intact — not an error.
        if (controller.signal.aborted) setStatus("Stopped");
        else {
          setError(e instanceof Error ? e.message : String(e));
          setStatus(null);
        }
      } finally {
        setBusy(false);
        abortRef.current = null;
      }
    },
    [model, settle, appendTurns]
  );

  const stop = () => abortRef.current?.abort();

  // Generate the first version when a freshly-created playground has none yet.
  // Not on reload: a chat that already has a version just compiles it below.
  React.useEffect(() => {
    if (startedRef.current || versions.length > 0 || !firstRequest || !model) return;
    startedRef.current = true;
    void run({ task: model.task, request: firstRequest }, null);
  }, [versions.length, firstRequest, model, run]);

  return null;
}
