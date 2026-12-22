import * as React from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** The line the dialog is centred on, as a share of the screen's height. */
const CENTRE = {
  third: "[--centre:calc(100%/3)]",
  quarter: "[--centre:25%]",
};

/**
 * A text field over what it finds, held above the middle of the screen. The
 * dialog is centred on its line, so anything taller than twice the space above
 * the line would push the field off the top: the height stops short of that, and
 * SpotlightResults scrolls instead.
 */
export function SpotlightDialog({
  title,
  description,
  centre,
  open,
  onClose,
  className,
  children,
}: {
  title: string;
  description: string;
  centre: keyof typeof CENTRE;
  open: boolean;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent
        className={cn(
          "top-(--centre) flex max-h-[calc(2*var(--centre)-1rem)] flex-col gap-0 overflow-hidden p-0",
          CENTRE[centre],
          className
        )}
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function SpotlightField({ icon, ...input }: { icon: React.ReactNode } & React.ComponentProps<"input">) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
      {icon}
      <input
        autoFocus
        className="h-full flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground disabled:opacity-60"
        {...input}
      />
    </div>
  );
}

export function SpotlightResults({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("min-h-0 overflow-y-auto", className)} {...props} />;
}
