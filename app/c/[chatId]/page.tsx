"use client";

import { useParams } from "next/navigation";

import { TaskSurface } from "@/components/chat/task-surface";
import { useChatStore } from "@/hooks/use-chat-store";
import { taskForModel } from "@/hooks/use-model-store";

export default function ChatPage() {
  const { chatId } = useParams<{ chatId: string }>();
  const hasHydrated = useChatStore((state) => state.hasHydrated);
  const modelId = useChatStore(
    (state) => state.chats.find((c) => c.id === chatId)?.modelId
  );

  // The surface seeds an AI SDK Chat instance from the store on mount, so it
  // must not render until the stored transcript has been read back.
  if (!hasHydrated) return null;

  // Unknown chats fall through to ChatView, which owns the "not found" state.
  const task = modelId ? taskForModel(modelId) : "text-generation";
  return <TaskSurface task={task} chatId={chatId} />;
}
