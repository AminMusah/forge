"use client";

import * as React from "react";
import { toast } from "sonner";
import { Check, DesktopDownload, Trash5 } from "reicon-react";
import { ThinkingOrb } from "thinking-orbs";

import { canRun, openLabel } from "@/lib/tasks";
import { Button } from "@/components/ui/button";
import { useModal } from "@/hooks/use-modal-store";
import { useHasWebGPU } from "@/hooks/use-has-webgpu";
import {
  DEFAULT_DTYPE,
  DETACHED,
  downloadState,
  formatBytes,
  loadSpecFor,
  preload,
  removeDownload,
  type Dtype,
} from "@/lib/browser-models";
import type { Model } from "@/lib/types";

interface BrowserModelRowProps {
  model: Model;
  onUse: (model: Model) => void;
}

/**
 * A model that runs on the user's own GPU. Downloading is deliberate — the
 * weights are hundreds of megabytes, so it never happens as a side effect of
 * sending a message.
 */
export function BrowserModelRow({ model, onUse }: BrowserModelRowProps) {
  const { onOpen } = useModal();
  // Which quantization to download/run. Defaults to q4 (safe across GPUs); the
  // picker lets a user trade size/quality on models that ship other builds. A
  // different quant is a different cached file, so switching re-evaluates the
  // download state below.
  const [dtype, setDtype] = React.useState<Dtype>(model.dtype ?? DEFAULT_DTYPE);

  const [size, setSize] = React.useState(0);
  const [downloaded, setDownloaded] = React.useState<boolean | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const webgpu = useHasWebGPU();
  const verdict = canRun(model);
  // Why the row's action is unavailable — Forge can't run this task/model, or
  // this browser lacks WebGPU. Shown in the row and used to gate the button.
  const disabledReason = !verdict.ok
    ? verdict.reason
    : webgpu === false
      ? "Needs WebGPU — update your browser (iOS 26+ on iPhone)"
      : undefined;

  const spec = React.useMemo(() => loadSpecFor(model, dtype), [model, dtype]);

  // Cache Storage is the source of truth — no bookkeeping of ours to drift. A
  // lookup costs a request per file, and a search replaces all 20 rows at once,
  // so it runs only for a row on screen (below) or after the user acts.
  const refresh = React.useCallback(
    async (signal: AbortSignal) => {
      try {
        const state = await downloadState(spec, signal);
        setDownloaded(state.present);
        setSize(state.bytes);
      } catch (error) {
        if (signal.aborted) return;
        // A row whose size can't be read is still downloadable.
        console.warn("[models] couldn't size", spec.modelId, error);
        setDownloaded(false);
      }
    },
    [spec]
  );

  const rowRef = React.useRef<HTMLLIElement>(null);

  // Defer the network read until the row is actually on screen, and abort it if
  // the row leaves (a new search) before its HEADs return.
  React.useEffect(() => {
    const element = rowRef.current;
    if (!element) return;
    const controller = new AbortController();

    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void refresh(controller.signal);
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [refresh]);

  const download = async () => {
    setStatus("Starting…");
    try {
      // Runs through the shared worker, so the model is compiled and warm
      // afterwards — the first message streams immediately.
      await preload(spec, { signal: DETACHED, onProgress: setStatus });
      toast.success(`${model.name} ready`, {
        description: "It runs on your GPU — no token, no credits.",
      });
      await refresh(DETACHED);
    } catch (error) {
      toast.error("Download failed", {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setStatus(null);
    }
  };

  // Deleting hundreds of megabytes is worth a confirmation — re-downloading it
  // is a long wait, and the click sits right beside "Use in chat".
  const confirmRemove = () => {
    onOpen("removeModel", {
      model,
      size: formatBytes(size),
      onConfirm: async () => {
        await removeDownload(model.id);
        toast.success(`${model.name} removed`);
        await refresh(DETACHED);
      },
    });
  };

  return (
    <li
      ref={rowRef}
      className="flex items-center gap-3 rounded-lg border bg-card p-3 transition-colors duration-150 hover:bg-muted/40"
    >
      <div className="grid min-w-0 flex-1 leading-tight">
        <span className="truncate text-sm font-medium">{model.id}</span>
        <span className="truncate text-xs text-muted-foreground">
          {model.description}
        </span>
      </div>

      {status ? (
        <span className="hidden shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground sm:inline">
          {status}
        </span>
      ) : (
        <span className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
          {model.dtypes && model.dtypes.length > 1 ? (
            <select
              value={dtype}
              onChange={(e) => setDtype(e.target.value as Dtype)}
              title="Quantization. q4 is the safe default; smaller/other builds can degrade on some GPUs, and each is a separate download."
              className="rounded-full border bg-transparent px-2 py-0.5 text-xs text-muted-foreground outline-none focus:border-ring"
            >
              {model.dtypes.map((d) => (
                <option key={d} value={d} className="bg-background text-foreground">
                  {d}
                </option>
              ))}
            </select>
          ) : (
            <span className="rounded-full border px-2 py-0.5">{dtype}</span>
          )}
          {size > 0 && <span>{formatBytes(size)}</span>}
        </span>
      )}

      {/* Visible reason when a button is disabled — a `disabled` button hides its
          own title tooltip, so the reason has to be in the row. */}
      {!status && disabledReason && (
        <span className="hidden max-w-40 shrink-0 text-right text-xs text-muted-foreground md:inline">
          {disabledReason}
        </span>
      )}

      {status ? (
        <Button size="sm" variant="outline" disabled className="gap-1.5">
          <ThinkingOrb state="working" size={20} aria-hidden />
          Downloading
        </Button>
      ) : downloaded ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Remove downloaded model"
            onClick={confirmRemove}
          >
            <Trash5 />
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!verdict.ok}
            onClick={() => onUse({ ...model, dtype })}
          >
            <Check className="size-3.5" />
            {openLabel(model.task)}
          </Button>
        </>
      ) : (
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          // Don't let someone spend a multi-hundred-MB download on a model we
          // then refuse to run.
          disabled={webgpu !== true || downloaded === null || !verdict.ok}
          onClick={() => void download()}
        >
          <DesktopDownload className="size-3.5" />
          Download
        </Button>
      )}
    </li>
  );
}
