"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { ChatRound, Search } from "reicon-react";

import {
  SpotlightDialog,
  SpotlightField,
  SpotlightResults,
} from "@/components/modals/spotlight-dialog";
import { useChatList } from "@/hooks/use-chat-store";
import { useModal } from "@/hooks/use-modal-store";

export function SearchChatsModal() {
  const router = useRouter();
  const { type, isOpen, onClose } = useModal();
  const chats = useChatList();
  const [query, setQuery] = React.useState("");

  const open = isOpen && type === "searchChats";
  const results = chats.filter((chat) =>
    chat.title.toLowerCase().includes(query.trim().toLowerCase())
  );

  const handleClose = () => {
    setQuery("");
    onClose();
  };

  return (
    <SpotlightDialog
      title="Search chats"
      description="Find a conversation by title"
      centre="third"
      open={open}
      onClose={handleClose}
      className="sm:max-w-md"
    >
      <SpotlightField
        icon={<Search className="size-4 shrink-0 text-muted-foreground" />}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search chats..."
      />
      <SpotlightResults className="max-h-80 p-stack-xs">
        {results.length === 0 ? (
          <p className="py-empty-y text-center text-sm text-muted-foreground">
            No chats found.
          </p>
        ) : (
          results.map((chat) => (
            <button
              key={chat.id}
              type="button"
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-stack-xs text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:outline-none"
              onClick={() => {
                router.push(`/c/${chat.id}`);
                handleClose();
              }}
            >
              <ChatRound className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{chat.title}</span>
            </button>
          ))
        )}
      </SpotlightResults>
    </SpotlightDialog>
  );
}
