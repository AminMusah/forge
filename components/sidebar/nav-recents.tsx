"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChatRoundLine,
  Flask,
  MoreH,
  Pen2,
  Trash5,
} from "reicon-react";

import { CollapsibleMenuGroup } from "@/components/sidebar/collapsible-menu-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { useChatList, useChatStore } from "@/hooks/use-chat-store";
import { useModal } from "@/hooks/use-modal-store";
import { modelById } from "@/hooks/use-model-store";
import type { ChatSummary } from "@/lib/types";

/**
 * Recents are split by SURFACE, not per-task: a text-generation chat is the
 * hand-built ChatView, everything else is a generated PlaygroundView — the two
 * real surfaces. Within each, chats stay newest-first (the store's order).
 */
type Surface = "chat" | "playground";

const surfaceOf = (modelId: string): Surface =>
  (modelById(modelId)?.task ?? "text-generation") === "text-generation" ? "chat" : "playground";

const SURFACES: { key: Surface; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "chat", label: "Chats", icon: ChatRoundLine },
  { key: "playground", label: "Playgrounds", icon: Flask },
];

interface RecentRowProps {
  chat: ChatSummary;
  isActive: boolean;
}

/** Memoized: useChatList keeps the summaries of the chats that didn't change. */
const RecentRow = React.memo(function RecentRow({ chat, isActive }: RecentRowProps) {
  const { onOpen } = useModal();

  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        render={<Link href={`/c/${chat.id}`} />}
        isActive={isActive}
      >
        <span className="truncate" title={chat.title}>
          {chat.title}
        </span>
      </SidebarMenuSubButton>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SidebarMenuAction
              showOnHover
              className="top-1 group-hover/menu-sub-item:opacity-100 group-focus-within/menu-sub-item:opacity-100"
            >
              <MoreH />
              <span className="sr-only">Chat options</span>
            </SidebarMenuAction>
          }
        />
        <DropdownMenuContent
          className="w-48 rounded-lg"
          side="bottom"
          align="start"
        >
          <DropdownMenuItem onClick={() => onOpen("renameChat", { chat })}>
            <Pen2 className="text-muted-foreground" />
            <span>Rename</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onOpen("deleteChat", { chat })}
          >
            <Trash5 />
            <span>Delete</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuSubItem>
  );
});

export function NavRecents() {
  const pathname = usePathname();
  const hasHydrated = useChatStore((state) => state.hasHydrated);

  const chats = useChatList();

  const activeChat = chats.find((chat) => pathname === `/c/${chat.id}`);
  const activeSurface = activeChat ? surfaceOf(activeChat.modelId) : null;

  // Each chat's surface computed once per list change, not once per surface
  // per render — surfaceOf scans the model catalog.
  const bucketed = React.useMemo(() => {
    const bySurface: Record<Surface, ChatSummary[]> = { chat: [], playground: [] };
    for (const chat of chats) bySurface[surfaceOf(chat.modelId)].push(chat);
    return bySurface;
  }, [chats]);

  // Stay silent until stored chats are read, rather than flashing "no chats".
  if (!hasHydrated || chats.length === 0) return null;

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>Recents</SidebarGroupLabel>
      <SidebarMenu>
        {SURFACES.map(({ key, label, icon: Icon }) => {
          const bucket = bucketed[key];
          if (bucket.length === 0) return null;
          return (
            <CollapsibleMenuGroup
              key={key}
              label={label}
              icon={<Icon />}
              active={activeSurface === key}
            >
              {bucket.map((chat) => (
                <RecentRow
                  key={chat.id}
                  chat={chat}
                  isActive={pathname === `/c/${chat.id}`}
                />
              ))}
            </CollapsibleMenuGroup>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
