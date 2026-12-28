"use client";

import * as React from "react";

import { CommandPalette } from "@/components/command-palette/command-palette";
import { BenchmarkModal } from "@/components/modals/benchmark-modal";
import { CheckModelModal } from "@/components/modals/check-model-modal";
import { DeleteChatModal } from "@/components/modals/delete-chat-modal";
import { OpenLocalModelModal } from "@/components/modals/open-local-model-modal";
import { ProvidersModal } from "@/components/modals/providers-modal";
import { RemoveModelModal } from "@/components/modals/remove-model-modal";
import { RenameChatModal } from "@/components/modals/rename-chat-modal";
import { ShareModelModal } from "@/components/modals/share-model-modal";
import { SearchChatsModal } from "@/components/modals/search-chats-modal";
import { useChatProviderStore } from "@/hooks/use-chat-provider-store";
import { useCodegenProviderStore } from "@/hooks/use-codegen-provider-store";
import { useTokenStore } from "@/hooks/use-token-store";
import { useMounted } from "@/lib/client-env";

export function ModalProvider() {
  const mounted = useMounted();
  const refreshToken = useTokenStore((state) => state.refresh);
  const refreshChat = useChatProviderStore((state) => state.refresh);
  const refreshCodegen = useCodegenProviderStore((state) => state.refresh);

  React.useEffect(() => {
    // Every credential lives in an httpOnly cookie, so only the server can tell
    // us whether it's set.
    void refreshToken();
    void refreshChat();
    void refreshCodegen();
  }, [refreshToken, refreshChat, refreshCodegen]);

  if (!mounted) return null;

  return (
    <>
      <SearchChatsModal />
      <RenameChatModal />
      <DeleteChatModal />
      <ProvidersModal />
      <RemoveModelModal />
      <OpenLocalModelModal />
      <CheckModelModal />
      <ShareModelModal />
      <BenchmarkModal />
      <CommandPalette />
    </>
  );
}
