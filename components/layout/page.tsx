import type * as React from "react";

import { cn } from "@/lib/utils";

const SIZES = {
  // As tall as the space it is given: a list in it scrolls by itself.
  reading: "h-full min-h-0 max-w-3xl",
  // As tall as its content, for a wide table: the whole page scrolls. `relative` keeps the table's
  // screen-reader text inside that scroller. Without it the document grows and scrolls too.
  table: "relative max-w-5xl",
};

/** A page with a title: its width, its padding, and the space between header and content. */
export function Page({
  title,
  description,
  actions,
  size = "reading",
  children,
}: {
  title: string;
  description: React.ReactNode;
  /** Shown at the end of the title's row, or under it on a narrow screen. */
  actions?: React.ReactNode;
  size?: keyof typeof SIZES;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mx-auto flex w-full flex-col gap-stack-md px-4 py-page-y", SIZES[size])}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-stack-xs">
        <div>
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}
