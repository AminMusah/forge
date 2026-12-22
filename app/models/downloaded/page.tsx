"use client";

import * as React from "react";
import { toast } from "sonner";
import { Trash5 } from "reicon-react";

import { Button } from "@/components/ui/button";
import { useChatProviderStore } from "@/hooks/use-chat-provider-store";
import { useCodegenProviderStore } from "@/hooks/use-codegen-provider-store";
import { useModal } from "@/hooks/use-modal-store";
import { forgetModel, isBroken, useCatalog, useLearned } from "@/hooks/use-model-store";
import { formatBytes, listDownloads, removeDownload } from "@/lib/browser-models";
import { isLocalBaseURL } from "@/lib/connection";
import { useLocalEndpoints } from "@/lib/deployment/client";
import { useLatestRun } from "@/lib/lifetime";
import { listOllamaModels, removeOllamaModel } from "@/lib/ollama-storage";
import { useOpenModel } from "@/hooks/use-open-model";
import { openLabel } from "@/lib/tasks";
import type { Model } from "@/lib/types";

type Downloads = Awaited<ReturnType<typeof listDownloads>>;
type Installed = Awaited<ReturnType<typeof listOllamaModels>>;

/** A row in the storage list — a model on disk we can measure and free. */
interface Entry {
  id: string;
  label: string;
  sub?: string;
  bytes: number;
  /**
   * The catalog entry, when we have one — it carries the task, which is what
   * decides whether opening it means chat or a playground. Absent for Ollama
   * models (managed through the Providers connection, not the catalog) and for
   * anything cached before it was ever added to the store.
   */
  model?: Model;
  /** It failed when it ran in this browser, so the catalog hides it everywhere else. */
  broken?: boolean;
}

/**
 * What's actually on disk — the counterpart of the search page. Cache-driven
 * (browser/WebGPU weights) plus, when a local Ollama connection is configured,
 * its models via the native API. Both freeable, behind the confirm dialog.
 */
export default function DownloadedPage() {
  const { onOpen } = useModal();
  const openModel = useOpenModel();
  const models = useCatalog({ includeBroken: true });
  const learned = useLearned();
  const chatBase = useChatProviderStore((s) => s.baseURL);
  const codegenBase = useCodegenProviderStore((s) => s.baseURL);
  const refreshChat = useChatProviderStore((s) => s.refresh);
  const refreshCodegen = useCodegenProviderStore((s) => s.refresh);

  const [downloads, setDownloads] = React.useState<Downloads | null>(null);
  const [installed, setInstalled] = React.useState<{ base: string; models: Installed } | null>(null);

  const allowLocal = useLocalEndpoints();

  // The Ollama endpoint rides whichever configured connection is local. The
  // stored one can be out of reach: localhost cookies are shared across ports,
  // so `next start` sees what `next dev` saved.
  const localBase = React.useMemo(
    () => (allowLocal && [chatBase, codegenBase].find((b) => b && isLocalBaseURL(b))) || null,
    [allowLocal, chatBase, codegenBase]
  );

  // The connection cookies are httpOnly, so ask the server what's set.
  React.useEffect(() => {
    void refreshChat();
    void refreshCodegen();
  }, [refreshChat, refreshCodegen]);

  const { start: readDownloads } = useLatestRun(() => listDownloads(), { onResult: setDownloads });
  const { start: readOllama, stop: stopOllama } = useLatestRun(
    async (_signal, base: string) => ({ base, models: await listOllamaModels(base) }),
    { onResult: setInstalled }
  );

  React.useEffect(() => readDownloads(), [readDownloads]);
  React.useEffect(() => {
    if (!localBase) return;
    readOllama(localBase);
    return stopOllama;
  }, [localBase, readOllama, stopOllama]);

  const browser = React.useMemo(
    () =>
      downloads?.map(({ modelId, bytes }): Entry => {
        const model = models.find((m) => m.id === modelId);
        return { id: modelId, label: model?.name ?? modelId, sub: modelId, bytes, model, broken: isBroken(learned[modelId]) };
      }) ?? null,
    [downloads, models, learned]
  );
  const ollama = React.useMemo(
    () =>
      installed && installed.base === localBase
        ? installed.models.map(({ name, bytes }): Entry => ({ id: name, label: name, bytes }))
        : null,
    [installed, localBase]
  );

  const total = [...(browser ?? []), ...(ollama ?? [])].reduce(
    (sum, e) => sum + e.bytes,
    0
  );

  const freeBrowser = (e: Entry) =>
    onOpen("removeModel", {
      name: e.label,
      size: formatBytes(e.bytes),
      location: "this browser",
      onConfirm: async () => {
        await removeDownload(e.id);
        toast.success(`${e.label} removed`);
        setDownloads(await listDownloads());
      },
    });

  const freeOllama = (e: Entry) =>
    onOpen("removeModel", {
      title: `Remove "${e.label}" from Ollama?`,
      // Spell out that this is a real deletion from Ollama, not just Forge — the
      // weights are the user's own pull and expensive to get back.
      description: `This removes "${e.label}" from Ollama entirely — the same as running 'ollama rm ${e.id}', not just from Forge — freeing ${formatBytes(
        e.bytes
      )}. You'd need to 'ollama pull ${e.id}' (~${formatBytes(
        e.bytes
      )}) to use it again.`,
      onConfirm: async () => {
        const base = localBase!;
        try {
          await removeOllamaModel(base, e.id);
          toast.success(`${e.label} removed`);
          setInstalled({ base, models: await listOllamaModels(base) });
        } catch (err) {
          toast.error("Couldn't remove", {
            description: err instanceof Error ? err.message : undefined,
          });
        }
      },
    });

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl min-h-0 flex-col gap-4 px-4 py-6">
      <div>
        <h1 className="text-lg font-semibold">Downloaded</h1>
        <p className="text-sm text-muted-foreground">
          Models on your machine{total > 0 ? ` · ${formatBytes(total)} total` : ""}.
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pb-4">
        <Section
          title="Browser · WebGPU"
          entries={browser}
          empty="No models downloaded to this browser yet."
          onFree={freeBrowser}
          onUse={openModel}
          onForget={forgetModel}
        />

        {localBase ? (
          <Section
            title="Ollama"
            entries={ollama}
            empty="No models installed in Ollama."
            onFree={freeOllama}
          />
        ) : allowLocal ? (
          // Only worth prompting where the user can actually act on it. On a
          // deploy this section is omitted entirely rather than pointing at a
          // Providers option that isn't offered there.
          <div>
            <h2 className="mb-2 text-sm font-medium">Ollama</h2>
            <p className="text-sm text-muted-foreground">
              Configure a local (Ollama) provider in Providers to see and manage
              its models here.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Section({
  title,
  entries,
  empty,
  onFree,
  onUse,
  onForget,
}: {
  title: string;
  entries: Entry[] | null;
  empty: string;
  onFree: (entry: Entry) => void;
  /** Omitted for sections whose rows aren't openable (Ollama). */
  onUse?: (model: Model) => void;
  /** Takes a broken model out of Forge's catalog. Its files stay until freed. */
  onForget?: (modelId: string) => void;
}) {
  return (
    <div>
      <h2 className="mb-2 text-sm font-medium">{title}</h2>
      {entries === null ? (
        <p className="text-sm text-muted-foreground">Checking…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center gap-3 rounded-lg border bg-card p-3"
            >
              <div className="grid min-w-0 flex-1 leading-tight">
                <span className="truncate text-sm font-medium">{entry.label}</span>
                {entry.sub && entry.sub !== entry.label && (
                  <span className="truncate text-xs text-muted-foreground">
                    {entry.sub}
                  </span>
                )}
                {entry.broken && (
                  <span className="truncate text-xs text-destructive">
                    Failed when it ran in this browser
                  </span>
                )}
              </div>
              <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                {formatBytes(entry.bytes)}
              </span>
              {/* Already downloaded, so opening it is the cheap, obvious next
                  step — this page listed what you have without offering any way
                  to use it. */}
              {entry.broken && onForget ? (
                <Button size="sm" variant="outline" onClick={() => onForget(entry.id)}>
                  Remove from Forge
                </Button>
              ) : onUse && entry.model && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onUse(entry.model!)}
                >
                  {openLabel(entry.model.task)}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Free ${entry.label}`}
                onClick={() => onFree(entry)}
              >
                <Trash5 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
