import { useShallow } from "zustand/react/shallow";

export function useStable(chatId: string) {
  const title = useChatStore((state) => state.chats.find((c) => c.id === chatId)?.title);
  const count = useChatStore((state) => state.chats.filter((c) => c.title).length);
  const ids = useChatStore(useShallow((state) => state.chats.map((c) => c.id)));
  const stats = useModelPerfStore((s) => (chatId ? s.stats[chatId] : undefined));
  return { title, count, ids, stats };
}
