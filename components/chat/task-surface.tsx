"use client";

import dynamic from "next/dynamic";

import { ChatView } from "@/components/chat/chat-view";
import { taskLabel, taskSpec, type HfTask } from "@/lib/tasks";

// The playground surface carries the whole codegen loop (compile, bridge,
// iframe) and the AI SDK behind it. A text chat is the common path and can
// never render one — don't make it download one.
const PlaygroundView = dynamic(
  () => import("@/components/chat/playground-view").then((m) => m.PlaygroundView),
  { ssr: false }
);

/**
 * Renders a chat on the surface its model's task names in lib/tasks.ts. Chat is
 * the one hand-built surface; every playground task gets a generated UI hosted by
 * PlaygroundView.
 */
export function TaskSurface({ task, chatId }: { task: HfTask; chatId: string }) {
  switch (taskSpec(task).surface) {
    case "chat":
      return <ChatView chatId={chatId} />;
    case "playground":
      return <PlaygroundView chatId={chatId} />;
    case null:
      return (
        <div className="flex h-full flex-col items-center justify-center gap-stack-xs px-4 text-center">
          <h1 className="text-lg font-semibold">
            {taskLabel(task)}{" "}isn&apos;t supported yet
          </h1>
          <p className="text-sm text-muted-foreground">
            This chat is pinned to a model Forge can&apos;t run. Pick another from
            the model menu.
          </p>
        </div>
      );
  }
}
