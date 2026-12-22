"use client";

import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { answerRunSharing, useRunSharing } from "@/hooks/use-run-sharing-store";

/** The switch behind the notice. Absent where this Forge stores no records. */
export function RunSharingSetting() {
  const status = useRunSharing();
  if (status === "unavailable") return null;
  const refused = status === "refused-by-browser";

  return (
    <>
      <Separator />
      <section>
        <div className="flex items-center gap-2">
          <h3 id="run-sharing" className="text-sm font-medium">
            Share benchmark results
          </h3>
          <Switch
            className="ml-auto"
            aria-labelledby="run-sharing"
            aria-describedby="run-sharing-details"
            checked={status === "on" || status === "unanswered"}
            disabled={refused}
            onCheckedChange={(on) => answerRunSharing(on ? "on" : "off")}
          />
        </div>
        <p id="run-sharing-details" className="mt-1 text-xs text-muted-foreground">
          {refused && "Off, because your browser sends the Global Privacy Control signal. "}
          After a model runs in your browser, Forge sends its name and quantization, how long it took to load and run,
          how many tokens it read and wrote, whether it worked, your GPU family, and your browser engine and operating
          system family. Never your prompts, outputs or files, and no identifier.
        </p>
      </section>
    </>
  );
}
