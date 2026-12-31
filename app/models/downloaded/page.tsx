"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Trash5 } from "reicon-react";

import { Page, Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { useChatProviderStore } from "@/hooks/use-chat-provider-store";
import { useCodegenProviderStore } from "@/hooks/use-codegen-provider-store";
import { useModal } from "@/hooks/use-modal-store";
import { forgetModel, isBroken, useCatalog, useLearned } from "@/hooks/use-model-store";
import { forgetShare, shareOf, useIsNewerThanShared, useShare } from "@/hooks/use-share-store";
import { formatBytes, isLocalModel, listDownloads, removeDownload } from "@/lib/browser-models";
import { isLocalBaseURL } from "@/lib/connection";
import { useLocalEndpoints } from "@/lib/deployment/client";
import { useLatestRun } from "@/lib/lifetime";
import { listOllamaModels, removeOllamaModel } from "@/lib/ollama-storage";
import { useOpenModel } from "@/hooks/use-open-model";
import { dropExamples } from "@/lib/model-check";
import { sharedLink } from "@/lib/sharing/repo";
import { checkContract, openLabel, taskLabel } from "@/lib/tasks";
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

/** How a model from the user's own files reads in the list. Its id is random and says nothing. */
function localEntry(id: string, bytes: number, model: Model | undefined, broken: boolean): Entry {
  if (!model) return { id, label: "Unnamed model", sub: "Only on this device. A save that didn't finish.", bytes };
  return { id, label: model.name, sub: bytes ? (shareOf(id) ? taskLabel(model.task) : `Only on this device · ${taskLabel(model.task)}`) : "The browser cleared its files. Replace them to use it again.", bytes, model, broken };
}

/**
 * What's actually on disk — the counterpart of the search page. Cache-driven
 * (browser/WebGPU weights) plus, when a local Ollama connection is configured,
 * its models via the native API. Both freeable, behind the confirm dialog.
 */
export default function DownloadedPage() {
  const { onOpen, isOpen } = useModal();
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

  // Again when a dialog closes: replacing a model's files changes what is saved.
  React.useEffect(() => {
    if (!isOpen) readDownloads();
  }, [isOpen, readDownloads]);
  React.useEffect(() => {
    if (!localBase) return;
    readOllama(localBase);
    return stopOllama;
  }, [localBase, readOllama, stopOllama]);

  const browser = React.useMemo(() => {
    if (!downloads) return null;
    // A local model is listed even when the browser cleared its files: nothing else says it is still here.
    const cleared = models.filter((m) => isLocalModel(m.id) && !downloads.some(({ modelId }) => modelId === m.id));
    return [...downloads, ...cleared.map(({ id }) => ({ modelId: id, bytes: 0 }))].map(({ modelId, bytes }): Entry => {
      const model = models.find((m) => m.id === modelId);
      const broken = isBroken(learned[modelId]);
      if (isLocalModel(modelId)) return localEntry(modelId, bytes, model, broken);
      return { id: modelId, label: model?.name ?? modelId, sub: modelId, bytes, model, broken };
    });
  }, [downloads, models, learned]);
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

  const freeBrowser = (e: Entry) => {
    const shared = shareOf(e.id);
    onOpen("removeModel", {
      name: e.label,
      size: formatBytes(e.bytes),
      location: "this browser",
      ...(isLocalModel(e.id) && {
        title: `Remove "${e.label}"?`,
        description: `Forge's copy (${formatBytes(e.bytes)}) is deleted from this browser, and its chats and pages stop working. Your own files aren't touched.${shared ? ` The shared copy stays public at huggingface.co/${shared.repo}. To take it down too, use Stop sharing first.` : ""}`,
      }),
      onConfirm: async () => {
        await removeDownload(e.id);
        // Without its files it is nothing: Forge can't download it again.
        if (isLocalModel(e.id)) {
          forgetModel(e.id);
          forgetShare(e.id);
          await dropExamples(e.id);
        }
        toast.success(`${e.label} removed`);
        setDownloads(await listDownloads());
      },
    });
  };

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
    <Page
      title="Downloaded"
      description={`Models on your machine${total > 0 ? ` · ${formatBytes(total)} total` : ""}.`}
    >
      <Stack gap="lg" className="min-h-0 flex-1 overflow-y-auto pb-stack-md">
        <Section
          title="Browser · WebGPU"
          entries={browser}
          empty="No models downloaded to this browser yet."
          onFree={freeBrowser}
          onUse={openModel}
          onForget={forgetModel}
          onReplace={(model) => onOpen("openLocalModel", { model })}
          onCheck={(model) => onOpen("checkModel", { model })}
          onShare={(model) => onOpen("shareModel", { model })}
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
            <h2 className="mb-stack-xs text-sm font-medium">Ollama</h2>
            <p className="text-sm text-muted-foreground">
              Configure a local (Ollama) provider in Providers to see and manage
              its models here.
            </p>
          </div>
        ) : null}
      </Stack>
    </Page>
  );
}

function Section({
  title,
  entries,
  empty,
  onFree,
  onUse,
  onForget,
  onReplace,
  onCheck,
  onShare,
}: {
  title: string;
  entries: Entry[] | null;
  empty: string;
  onFree: (entry: Entry) => void;
  /** Omitted for sections whose rows aren't openable (Ollama). */
  onUse?: (model: Model) => void;
  /** Takes a broken model out of Forge's catalog. Its files stay until freed. */
  onForget?: (modelId: string) => void;
  /** Gives a model from the user's own files new ones. */
  onReplace?: (model: Model) => void;
  /** Compares a local model's answers with the ones its user expects. */
  onCheck?: (model: Model) => void;
  /** Publishes a local model, so that others can run it. */
  onShare?: (model: Model) => void;
}) {
  return (
    <div>
      <h2 className="mb-stack-xs text-sm font-medium">{title}</h2>
      {entries === null ? (
        <p className="text-sm text-muted-foreground">Checking…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-stack-xs">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-stack-xs rounded-lg border bg-card p-stack-sm"
            >
              <div className="grid min-w-0 flex-1 basis-40 leading-tight">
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
              {onCheck && entry.model && isLocalModel(entry.id) && entry.bytes > 0 && checkContract(entry.model.task) && (
                <Button size="sm" variant="outline" onClick={() => onCheck(entry.model!)}>
                  Check
                </Button>
              )}
              {onReplace && entry.model && isLocalModel(entry.id) && (
                <Button size="sm" variant="outline" onClick={() => onReplace(entry.model!)}>
                  Replace files
                </Button>
              )}
              {onShare && entry.model && isLocalModel(entry.id) && <ShareButton model={entry.model} runs={!entry.broken && entry.bytes > 0} onShare={onShare} />}
              {isLocalModel(entry.id) && (entry.broken || entry.bytes === 0) ? null : entry.broken && onForget ? (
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
              {entry.model && isLocalModel(entry.id) && <SharedLine model={entry.model} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A shared model can be managed even when it no longer runs here. */
function ShareButton({ model, runs, onShare }: { model: Model; runs: boolean; onShare: (model: Model) => void }) {
  const shared = useShare(model.id) !== undefined;
  if (!shared && !runs) return null;
  return (
    <Button size="sm" variant="outline" onClick={() => onShare(model)}>
      {shared ? "Manage sharing" : "Share"}
    </Button>
  );
}

function SharedLine({ model }: { model: Model }) {
  const share = useShare(model.id);
  const newer = useIsNewerThanShared(model);
  if (!share) return null;
  return (
    <p className="w-full text-xs wrap-anywhere text-muted-foreground">
      Shared at{" "}
      <Link href={`/m/${share.repo}`} className="underline underline-offset-2 hover:text-foreground">
        {sharedLink(share.repo).replace(/^https?:\/\//, "")}
      </Link>
      {newer && ". Your copy here is newer."}
    </p>
  );
}
