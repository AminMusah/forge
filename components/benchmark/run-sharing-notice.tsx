"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { answerRunSharing, markNoticed, useRunSharing } from "@/hooks/use-run-sharing-store";
import { shareRuns } from "@/lib/benchmark/share-runs";

/** Sends run records, and asks about it once. In the page's flow, so it covers nothing. */
export function RunSharingNotice() {
  const status = useRunSharing();
  React.useEffect(shareRuns, []);

  // The live region is there before the notice, so a screen reader reads it out without losing its place.
  return (
    <div aria-live="polite" className="w-full shrink-0">
      {status === "unanswered" && <Notice />}
    </div>
  );
}

function Notice() {
  React.useEffect(() => {
    // A page opened in a background tab has shown nobody anything yet.
    const onVisible = () => {
      if (document.visibilityState === "visible") markNoticed();
    };
    onVisible();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  return (
    <section
      aria-label="Sharing benchmark results"
      className="flex flex-col gap-stack-xs border-b bg-muted/40 px-4 py-stack-xs sm:flex-row sm:items-center sm:gap-x-4"
    >
      <p className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Forge shares how fast models run on your device.</span>{" "}
        This happens as you use them, and no test is started. After each run, a community benchmark gets the
        model&apos;s name, its speed, whether it worked, your GPU family, and your browser engine and operating system
        family. Forge never sends your prompts, outputs or files,
        and attaches no identifier. You can change this any time under Providers.
      </p>
      <div className="flex shrink-0 gap-2">
        <Button variant="outline" size="lg" className="flex-1 sm:flex-none" onClick={() => answerRunSharing("off")}>
          Don&apos;t share
        </Button>
        <Button variant="outline" size="lg" className="flex-1 sm:flex-none" onClick={() => answerRunSharing("on")}>
          Keep sharing
        </Button>
      </div>
    </section>
  );
}
