"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "reicon-react";

import { ChatInput } from "@/components/chat/chat-input";
import { Button } from "@/components/ui/button";
import { useOpenModel } from "@/hooks/use-open-model";
import { useChatStore } from "@/hooks/use-chat-store";
import { selectModel, useCatalog, useSelectedModel } from "@/hooks/use-model-store";
import { startConversation } from "@/lib/conversation";
import { canRun, taskLabel, taskSpec } from "@/lib/tasks";
import { useHasWebGPU } from "@/lib/client-env";
import { formatBytes } from "@/lib/browser-models";
import { isGalleryModel } from "@/lib/models";
import { cn } from "@/lib/utils";
import type { MessageFile, Model } from "@/lib/types";

export function ChatPlaceholder() {
  const router = useRouter();
  const openModel = useOpenModel();
  const hasHydrated = useChatStore((state) => state.hasHydrated);
  const models = useCatalog();
  const selectedModel = useSelectedModel();

  // Default view is the claim + gallery; a chat card switches to the composer
  // without leaving this page — the landing cards open the composer inline
  // instead of navigating away to a new chat.
  const [composing, setComposing] = React.useState(false);

  // Optimistic until the probe answers: rendering every card as unavailable
  // and then flipping would be a bad first impression on the one page that
  // exists to make a good one.
  const webgpu = useHasWebGPU();

  // Only curated models belong on the landing page: a Hub model the user opened
  // once is no first impression (9d57107). The catalog has already left out any
  // model that broke in this browser.
  const demos = React.useMemo(
    () => models.filter(isGalleryModel).filter((m) => canRun(m).ok).sort((a, b) => a.order - b.order),
    [models]
  );

  // A chat created before rehydration would be overwritten by the stored chats a
  // moment later. Hydration is a mount effect so this is all but impossible, but
  // flush it first rather than risk dropping the message.
  const flush = () => {
    if (!hasHydrated) void useChatStore.persist.rehydrate();
  };

  const handleSend = (content: string, file?: MessageFile) => {
    flush();
    router.push(`/c/${startConversation(content, selectedModel.id, file)}`);
  };

  const handleCardClick = (model: Model) => {
    if (taskSpec(model.task).surface === "chat") {
      // The landing cards open the composer inline instead of navigating away
      // to a new chat: select the model, then switch to the composer.
      selectModel(model.id);
      setComposing(true);
      return;
    }
    openModel(model);
  };

  if (composing) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-stack-sm px-4">
        <div className="w-full max-w-2xl">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setComposing(false)}
            className="mb-stack-xs gap-1 text-muted-foreground"
          >
            <ChevronLeft className="size-3.5" />
            Back
          </Button>
          {/* No task filter: the home screen deliberately passes none, because
              switching task here is how you get to another surface. */}
          <ChatInput onSend={handleSend} autoFocus attachments />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col items-center gap-stack-xl overflow-y-auto px-4 py-stack-xl">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">
          Test open models without the setup
        </h1>
        <p className="mt-stack-xs text-sm text-muted-foreground">
          Hugging Face models running on your GPU, in the browser. No install, no
          account.
        </p>
      </div>

      <div className="grid w-full max-w-3xl grid-cols-1 gap-stack-sm sm:grid-cols-2">
        {demos.map((model) => {
          const unavailable = webgpu === false;
          return (
            <button
              key={model.id}
              type="button"
              disabled={unavailable}
              onClick={() => handleCardClick(model)}
              className={cn(
                "flex flex-col gap-stack-2xs rounded-lg border bg-card p-stack-md text-left transition-colors duration-150 ease-out",
                unavailable
                  ? "cursor-default opacity-60"
                  : "hover:bg-muted/40"
              )}
            >
              <span className="text-xs font-medium text-muted-foreground">
                {taskLabel(model.task)}
              </span>
              <span className="text-sm font-semibold">{model.name}</span>
              <span className="text-xs text-muted-foreground">
                {model.description}
              </span>
              <span className="mt-stack-2xs text-xs text-muted-foreground">
                {unavailable
                  ? "Needs WebGPU — update your browser (iOS 26+ on iPhone)"
                  : `${formatBytes(model.downloadBytes)} download`}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
