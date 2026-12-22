"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { NavMain } from "@/components/sidebar/nav-main";
import { NavRecents } from "@/components/sidebar/nav-recents";
import { TokenStatus } from "@/components/sidebar/token-status";
import { GitHubLink } from "@/components/github-link";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  useSidebar,
} from "@/components/ui/sidebar";

/** `benchmark`: this server has results to show. Without them the page only says so, which is no use in the menu. */
export function AppSidebar({ benchmark, ...props }: React.ComponentProps<typeof Sidebar> & { benchmark: boolean }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();

  // On mobile the sidebar is an overlay, so navigating left it covering the very
  // page it was asked for. Closing on pathname change rather than per-link means
  // Recents and anything added later are covered without remembering to.
  React.useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  return (
    <Sidebar collapsible="offcanvas" variant="floating" {...props}>
      <SidebarHeader>
        <div className="flex items-center gap-2 p-1 pt-stack-xs">
          {/* The mark + wordmark are the way home. Wraps only these two, not
              the GitHub/theme buttons beside them, so those keep their own
              actions. Same mark as app/icon.svg — a letterform rather than a
              glyph, because the favicon has to survive 16px. */}
          <Link
            href="/"
            aria-label="Forge home"
            className="flex min-w-0 flex-1 items-center gap-2"
          >
            <div className="flex aspect-square size-6 items-center justify-center rounded bg-[#123524]">
              <svg viewBox="0 0 12 20" className="h-3 w-auto" aria-hidden="true">
                <path d="M0 0h12v4H4v4h7v4H4v8H0z" fill="#ffffff" />
              </svg>
            </div>
            <span className="truncate text-sm font-semibold">Forge</span>
          </Link>
          <GitHubLink />
          <ThemeToggle />
        </div>
      </SidebarHeader>
      <SidebarContent>
        <NavMain benchmark={benchmark} />
        <NavRecents />
      </SidebarContent>
      <SidebarFooter>
        <TokenStatus />
      </SidebarFooter>
    </Sidebar>
  );
}
