"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { useHasWebGPU } from "@/lib/client-env";
import { openedShareLink } from "@/lib/playground/share";
import { useChatStore } from "@/hooks/use-chat-store";
import { openModel } from "@/hooks/use-model-store";
import { taskLabel } from "@/lib/tasks";
import type { HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/**
 * Opens a `/p` share link: decodes the fragment client-side (never sent to a
 * server), forks it into the recipient's own workspace as a new playground chat
 * seeded with the shared code, and redirects there. The recipient's browser
 * compiles and runs it — nothing is fetched, nothing is billed.
 */
export function SharedPlayground() {
  const router = useRouter();
  const webgpu = useHasWebGPU();
  const [broken, setBroken] = React.useState(false);
  const started = React.useRef(false);

  React.useEffect(() => {
    if (!webgpu || started.current) return; // started: StrictMode double-invoke guard
    started.current = true;
    (async () => {
      const payload = await openedShareLink();
      if (!payload) {
        setBroken(true);
        return;
      }
      const model: Model = {
        id: payload.modelId,
        name: payload.modelId.split("/").pop() ?? payload.modelId,
        description: "Shared playground",
        task: payload.task as HfTask,
        runtime: "browser",
        dtype: payload.dtype as Model["dtype"],
        revision: payload.revision,
      };
      openModel(model);
      const title = `${taskLabel(payload.task)} playground for ${model.name}`;
      const id = useChatStore.getState().createSharedChat(title, payload.modelId, payload.code);
      router.replace(`/c/${id}`);
    })();
  }, [webgpu, router]);

  return (
    <div className="flex h-svh items-center justify-center px-6 py-page-y text-center text-sm text-muted-foreground">
      {webgpu === false
        ? "This playground runs a model on your GPU. Open it in Chrome or Edge."
        : broken
          ? "This share link is broken or incomplete."
          : "Opening shared playground…"}
    </div>
  );
}
