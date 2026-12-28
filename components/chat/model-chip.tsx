"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Box, Check, ChevronExpandY, Gauge3, Share, Sparkles } from "reicon-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useChatProviderStore } from "@/hooks/use-chat-provider-store";
import { useModal } from "@/hooks/use-modal-store";
import { selectModel, useCatalog, useSelectedModel } from "@/hooks/use-model-store";
import { useModelPerfStore } from "@/hooks/use-model-perf-store";
import { canBenchmark } from "@/lib/benchmark/workloads";
import { useHasWebGPU } from "@/lib/client-env";
import { rebindConversation } from "@/lib/conversation";
import { isLocalModel } from "@/lib/browser-models";
import { taskSpec, type HfTask } from "@/lib/tasks";
import { selectTransport } from "@/lib/transport-kind";
import type { Model } from "@/lib/types";

/**
 * Models are grouped by WHERE THEY RUN, because that's the only thing separating
 * two entries with the same name — a BYO connection to gpt-oss-120b and the
 * catalog's router-backed one are both "gpt-oss-120b", and picking the wrong one
 * asks for a Hugging Face token you may not have. It's also what the user is
 * really choosing between: their GPU, their key, or ours.
 */
const GROUP_LABELS = {
  browser: "In your browser",
  byo: "Your provider",
  "hf-router": "Hugging Face",
} as const;

type Group = keyof typeof GROUP_LABELS;

/** Local-first, matching what a fresh install defaults to. */
const GROUP_ORDER: Group[] = ["browser", "byo", "hf-router"];

function groupOf(model: Model, chatBaseURL: string | null): Group {
  const kind = selectTransport(model, chatBaseURL);
  // "local" and "byo" are the same connection — they differ only in whether a
  // hosted server could reach the endpoint, which is plumbing, not a heading.
  return kind === "local" ? "byo" : kind;
}

interface ModelChipProps {
  /**
   * Restrict the menu to models for this task. Pass it inside an open chat: a
   * chat's task decides which surface renders it, so re-pinning a transcription
   * to a text model would swap the whole view out from under a thread of audio.
   * The home screen passes nothing — switching task there is the point.
   */
  task?: HfTask;
}

/** Shows the active model on the composer; picking re-pins the open chat. */
export function ModelChip({ task }: ModelChipProps) {
  const router = useRouter();
  const pathname = usePathname();
  const selectedModel = useSelectedModel();
  const { onOpen } = useModal();
  const benchmarkable = useHasWebGPU() !== false && canBenchmark(selectedModel);
  // Live perf for the active browser model, if it's generated at least once.
  const { loadMs, decodeTokensPerSecond } = useModelPerfStore((state) => state.stats[selectedModel.id]) ?? {};
  const perf = [
    loadMs !== undefined && `${(loadMs / 1000).toFixed(1)}s`,
    decodeTokensPerSecond !== undefined && `${Math.round(decodeTokensPerSecond)} tok/s`,
  ].filter(Boolean);

  // Includes the BYO-chat model (when a chat connection is set) alongside the
  // catalog, filtered to the open chat's task.
  const models = useCatalog({ task });
  const baseURL = useChatProviderStore((state) => state.baseURL);

  const groups = React.useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        items: models.filter((model) => groupOf(model, baseURL) === group),
      })).filter(({ items }) => items.length > 0),
    [models, baseURL]
  );

  const handleSelect = (model: Model) => {
    selectModel(model.id);
    const activeChatId = pathname.match(/^\/c\/([^/]+)$/)?.[1];
    if (activeChatId) rebindConversation(activeChatId, model.id);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1.5 rounded-full bg-muted px-3 text-xs hover:bg-muted/80"
          />
        }
      >
        <Sparkles className="size-3.5" />
        <span className="max-w-44 truncate">{selectedModel.name}</span>
        {perf.length > 0 && (
          <span className="hidden shrink-0 text-muted-foreground sm:inline">{perf.join(" · ")}</span>
        )}
        <ChevronExpandY className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-72">
        {groups.map(({ group, items }, index) => (
          <React.Fragment key={group}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuLabel>{GROUP_LABELS[group]}</DropdownMenuLabel>
              {items.map((model) => (
                <DropdownMenuItem
                  key={model.id}
                  onClick={() => handleSelect(model)}
                >
                  <div className="grid min-w-0 flex-1 leading-tight">
                    <span className="truncate font-medium">{model.name}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {model.description}
                    </span>
                  </div>
                  {model.id === selectedModel.id && (
                    <Check className="size-4 shrink-0" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </React.Fragment>
        ))}
        <DropdownMenuSeparator />
        {benchmarkable && (
          <DropdownMenuItem onClick={() => onOpen("benchmark", { model: selectedModel })}>
            <Gauge3 className="text-muted-foreground" />
            <span>Benchmark on my device</span>
          </DropdownMenuItem>
        )}
        {/* A playground has its own button, which shares the version on screen. */}
        {isLocalModel(selectedModel.id) && taskSpec(selectedModel.task).surface === "chat" && (
          <DropdownMenuItem onClick={() => onOpen("shareModel", { model: selectedModel })}>
            <Share className="text-muted-foreground" />
            <span>Share this model</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => router.push("/models")}>
          <Box className="text-muted-foreground" />
          <span>Browse models…</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
