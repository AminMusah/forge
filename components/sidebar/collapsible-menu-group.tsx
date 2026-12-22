"use client";

import * as React from "react";
import { ChevronRight } from "reicon-react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from "@/components/ui/sidebar";

interface CollapsibleMenuGroupProps {
  label: string;
  icon?: React.ReactNode;
  /** The group holds the current page. Becoming active opens it. */
  active: boolean;
  /** Rendered as a sibling of the trigger, e.g. a SidebarMenuAction dropdown. */
  headerAction?: React.ReactNode;
  /** SidebarMenuSubItem elements. */
  children: React.ReactNode;
}

/**
 * A collapsible sidebar menu row whose panel nests sub-items. It opens when the
 * user navigates into it, and otherwise stays as they left it.
 */
export function CollapsibleMenuGroup({
  label,
  icon,
  active,
  headerAction,
  children,
}: CollapsibleMenuGroupProps) {
  const [open, setOpen] = React.useState(active);
  const [wasActive, setWasActive] = React.useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) setOpen(true);
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="group/collapsible"
      render={<SidebarMenuItem />}
    >
      {/* Sub-item actions inside this li would trigger the menu button's
          has-menu-action pr-8 rule and shift the chevron; keep base padding. */}
      <CollapsibleTrigger
        render={
          <SidebarMenuButton className="group-has-data-[sidebar=menu-action]/menu-item:pr-2" />
        }
      >
        {icon}
        <span className="truncate">{label}</span>
        <ChevronRight className="ml-auto size-3.5 shrink-0 transition-transform duration-200 group-data-open/collapsible:rotate-90" />
      </CollapsibleTrigger>
      {headerAction}
      <CollapsibleContent>
        <SidebarMenuSub>{children}</SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}
