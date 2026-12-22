"use client";

import * as React from "react";
import { ArrowsRotate, Share } from "reicon-react";
import { toast } from "sonner";
import { ThinkingOrb } from "thinking-orbs";

import { Button } from "@/components/ui/button";
import { ChatInput } from "@/components/chat/chat-input";
import { CodeBlock } from "@/components/chat/code-block";
import { useChatStore } from "@/hooks/use-chat-store";
import { modelById, selectModel, useModel } from "@/hooks/use-model-store";
import { installPlaygroundBridge } from "@/lib/playground/bridge";
import { requestPlayground, type CodegenBody } from "@/lib/playground/codegen-client";
import { ForgeError } from "@/lib/forge-error";
import { useCodegenProviderStore } from "@/hooks/use-codegen-provider-store";
import { useModal } from "@/hooks/use-modal-store";
import { useModelPerfStore } from "@/hooks/use-model-perf-store";
import { useTokenStore } from "@/hooks/use-token-store";
import { compilePlayground } from "@/lib/playground/compile";
import { buildPlaygroundSrcdoc } from "@/lib/playground/iframe";
import { buildSharePath } from "@/lib/playground/share";
import { DEFAULT_DTYPE, loadSpecFor } from "@/lib/browser-models";
import { useLatestRun } from "@/lib/lifetime";
import type { HfTask } from "@/lib/tasks";
import type { ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * The generated-playground surface, and the whole point of the pivot: instead of
 * a hand-built view per task, ONE component hosts a UI the agent writes from the
 * task's contract (lib/tasks.ts). A playground IS a Chat — user turns are the request/modify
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

  const model = useModel(modelId);

  const iframeRef = React.useRef<HTMLIFrameElement>(null);
  const compiled = React.useRef(new Map<string, string>());

  const [current, setCurrent] = React.useState<string | null>(null);
  const [srcdoc, setSrcdoc] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [compiling, setCompiling] = React.useState(false);
  const [showCode, setShowCode] = React.useState(false);
  /**
   * The credentials in play when codegen last dead-ended (402), or null. A 402
   * means no credential currently held can generate — which stays true until the
   * credentials CHANGE. Comparing a fingerprint rather than testing `!hasToken`
   * is what lets the wall fire for someone who HAS a token that has nothing left
   * in it; testing absence hid that case entirely.
   */
  const [spentWith, setSpentWith] = React.useState<string | null>(null);
  /** The route's own 402 copy — it knows WHICH credential ran out; we don't. */
  const [wallMessage, setWallMessage] = React.useState<string | null>(null);

  const { onOpen } = useModal();
  const perf = useModelPerfStore((s) => (model ? s.stats[model.id] : undefined));
  const hasCodegenProvider = useCodegenProviderStore((s) => s.hasProvider);
  const hasToken = useTokenStore((s) => s.hasToken);
  // Self-healing: saving a codegen connection OR an HF token changes the
  // fingerprint, so the wall lifts the moment the credentials differ from the
  // ones that dead-ended.
  const credentials = `${hasCodegenProvider}:${hasToken}`;
  const blocked = spentWith !== null && spentWith === credentials;

  const versions = React.useMemo(
    () => messages.filter((m) => m.role === "assistant"),
    [messages]
  );
  const firstRequest = messages.find((m) => m.role === "user")?.content ?? "";
  const currentCode = versions.find((v) => v.id === current)?.content ?? "";

  // Keep the model chip describing this chat.
  React.useEffect(() => {
    const m = modelById(modelId);
    if (m) selectModel(m.id);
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
    async (task: HfTask, fresh: string, signal: AbortSignal): Promise<string> => {
      let code = fresh;
      for (let attempt = 0; ; attempt++) {
        try {
          setStatus(attempt ? `Compiling fix ${attempt}/${MAX_FIX}…` : "Compiling…");
          await compilePlayground(code); // throws on failure
          return code;
        } catch (compileError) {
          signal.throwIfAborted();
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

  const { start: generate, stop, running: busy } = useLatestRun(
    async (signal, body: CodegenBody, userTurn: string | null): Promise<ChatMessage[]> => {
      setError(null);
      setStatus("Generating playground…");
      const fresh = await requestPlayground(body, signal);
      const assistant = message("assistant", await settle(body.task, fresh, signal));
      return userTurn ? [message("user", userTurn), assistant] : [assistant];
    },
    {
      onResult: (turns) => {
        appendTurns(turns);
        setCurrent(turns[turns.length - 1].id);
        setSpentWith(null);
        setWallMessage(null);
      },
      // Stop leaves the previous version intact — not an error.
      onStopped: () => setStatus("Stopped"),
      onError: (e) => {
        // A spent allowance is the one failure retrying can never clear — record which
        // credentials it happened under so the controls can offer the fix.
        if (e instanceof ForgeError && e.code === "allowance-spent") {
          setSpentWith(credentials);
          setWallMessage(e.message);
        }
        setError(e instanceof Error ? e.message : String(e));
        setStatus(null);
      },
    }
  );

  // Generate the first version when a freshly-created playground has none yet.
  // Not on reload: a chat that already has a version just compiles it below.
  const task = model?.task;
  const needsFirstVersion = versions.length === 0;
  React.useEffect(() => {
    if (needsFirstVersion && firstRequest && task) generate({ task, request: firstRequest }, null);
  }, [needsFirstVersion, firstRequest, task, generate]);

  return null;
}
