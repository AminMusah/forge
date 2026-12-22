import type * as React from "react";

import { cn } from "@/lib/utils";

const GAPS = {
  xs: "gap-stack-xs",
  sm: "gap-stack-sm",
  md: "gap-stack-md",
  lg: "gap-stack-lg",
};

/** A column. The gap names how its children relate; app/globals.css says what each one is for. */
export function Stack({ gap, className, ...props }: { gap: keyof typeof GAPS } & React.ComponentProps<"div">) {
  return <div className={cn("flex flex-col", GAPS[gap], className)} {...props} />;
}
