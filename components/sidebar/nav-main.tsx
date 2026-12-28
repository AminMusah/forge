"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Box, ChartBar, Plus, Search, Sparkles } from "reicon-react";

import { CollapsibleMenuGroup } from "@/components/sidebar/collapsible-menu-group";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { useModal } from "@/hooks/use-modal-store";
import { useCommandPaletteStore } from "@/hooks/use-command-palette-store";

/** Where models are found. The user's own come through a dialog, so they are not a page here. */
const modelSources = [{ name: "Hugging Face", url: "/models" }];

export function NavMain({ benchmark }: { benchmark: boolean }) {
  const pathname = usePathname();
  const { onOpen } = useModal();
  const openCommand = useCommandPaletteStore((state) => state.open);

  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton render={<Link href="/" />} isActive={pathname === "/"}>
            <Plus />
            <span>New chat</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={() => onOpen("searchChats")}>
            <Search />
            <span>Search chats</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={openCommand}>
            <Sparkles />
            <span>Command</span>
            <kbd className="ml-auto text-2xs tracking-wide text-muted-foreground">
              ⌘K
            </kbd>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <CollapsibleMenuGroup
          label="Models"
          icon={<Box />}
          active={pathname.startsWith("/models")}
        >
          {modelSources.map((source) => (
            <SidebarMenuSubItem key={source.url}>
              <SidebarMenuSubButton
                render={<Link href={source.url} />}
                isActive={pathname === source.url}
              >
                <span className="truncate">{source.name}</span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
          <SidebarMenuSubItem>
            <SidebarMenuSubButton
              render={<Link href="/models/downloaded" />}
              isActive={pathname === "/models/downloaded"}
            >
              <span className="truncate">Downloaded</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
          <SidebarMenuSubItem>
            <SidebarMenuSubButton render={<button type="button" />} className="w-full" onClick={() => onOpen("openLocalModel")}>
              <span className="truncate">Open your own model</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        </CollapsibleMenuGroup>
        {benchmark && (
          <SidebarMenuItem>
            <SidebarMenuButton render={<Link href="/benchmark" />} isActive={pathname === "/benchmark"}>
              <ChartBar />
              <span>Benchmark</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
    </SidebarGroup>
  );
}
