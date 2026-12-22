import type * as React from "react";

/** A page with a title: its width, its padding, and the space between header and content. */
export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description: React.ReactNode;
  /** Shown at the end of the title's row. */
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto flex h-full w-full max-w-3xl min-h-0 flex-col gap-stack-md px-4 py-page-y">
      <div className="flex items-start justify-between gap-4">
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
