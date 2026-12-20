"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft } from "reicon-react";

import { ChatInput } from "@/components/chat/chat-input";
import { Button } from "@/components/ui/button";
import { useOpenModel } from "@/hooks/use-open-model";
import { useChatStore } from "@/hooks/use-chat-store";
import { useModelStore } from "@/hooks/use-model-store";
import { startConversation } from "@/lib/conversation";
import { canRun, taskLabel, taskSpec } from "@/lib/tasks";
import { useHasWebGPU } from "@/hooks/use-has-webgpu";
import { formatBytes } from "@/lib/browser-models";
import { defaultModels, isGalleryModel, type GalleryModel } from "@/lib/models";
import { cn } from "@/lib/utils";
import type { MessageFile, Model } from "@/lib/types";

/**
 * Only the curated catalog belongs on the landing page. The model store also
 * holds every Hub model the user has ever opened, and nothing removes those, so
 * drawing the gallery from it let one broken pick become a permanent fixture of
 * the page that exists to make a good first impression. Order and size come
 * from the curated entry, because a stored copy may predate them.
 */
const GALLERY = new Map(defaultModels.filter(isGalleryModel).map((m) => [m.id, m]));

export function ChatPlaceholder() {
  const router = useRouter();
  const openModel = useOpenModel();
  const hasHydrated = useChatStore((state) => state.hasHydrated);
  const models = useModelStore((state) => state.models);
  const selectedModel = useModelStore((state) => state.selectedModel);
  const setModel = useModelStore((state) => state.setModel);

  // Default view is the claim + gallery; a chat card switches to the composer
  // without leaving this page — the landing cards open the composer inline
  // instead of navigating away to a new chat.
  const [composing, setComposing] = React.useState(false);

  // Optimistic until the probe answers: rendering every card as unavailable
  // and then flipping would be a bad first impression on the one page that
  // exists to make a good one.
  const webgpu = useHasWebGPU();

  const demos = React.useMemo(
    () =>
      models
        .flatMap((m): (Model & Pick<GalleryModel, "order" | "downloadBytes">)[] => {
          const curated = GALLERY.get(m.id);
          return curated && m.runtime === "browser" && canRun(m).ok
            ? [{ ...m, order: curated.order, downloadBytes: curated.downloadBytes }]
            : [];
        })
        .sort((a, b) => a.order - b.order),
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
      setModel(model);
      setComposing(true);
      return;
    }
    openModel(model);
  };

  if (composing) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4">
        <div className="w-full max-w-2xl">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setComposing(false)}
            className="mb-2 gap-1 text-muted-foreground"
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
    <div className="flex h-full flex-col items-center gap-8 overflow-y-auto px-4 py-10">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">
          Test open models without the setup
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Hugging Face models running on your GPU, in the browser. No install, no
          account.
        </p>
      </div>

      <div className="grid w-full max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2">
        {demos.map((model) => {
          const unavailable = webgpu === false;
          return (
            <button
              key={model.id}
              type="button"
              disabled={unavailable}
              onClick={() => handleCardClick(model)}
              className={cn(
                "flex flex-col gap-1 rounded-lg border bg-card p-4 text-left transition-colors duration-150 ease-out",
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
              <span className="mt-1 text-xs text-muted-foreground">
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
