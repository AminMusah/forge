"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, FolderAdd, Search } from "reicon-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Page } from "@/components/layout";
import { BrowserModelRow } from "@/components/models/browser-model-row";
import { useModal } from "@/hooks/use-modal-store";
import { useOpenModel } from "@/hooks/use-open-model";
import { formatBytes, listDownloads } from "@/lib/browser-models";
import { useLatestRun } from "@/lib/lifetime";
import { cn } from "@/lib/utils";
import {
  searchHubModels,
  type HubSearchOptions,
  type HubSort,
  type Runtime,
} from "@/lib/hf-search";
import { canRun, hfTasks, openLabel, taskLabel, type HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

const sortLabels: Record<HubSort, string> = {
  trendingScore: "Trending",
  downloads: "Most downloads",
  likes: "Most likes",
  createdAt: "Newest",
};

/**
 * Query params are user input, so every one falls back rather than being
 * trusted — an unknown ?task= must not break the search.
 */
function paramTask(value: string | null): HfTask {
  return (hfTasks as readonly string[]).includes(value ?? "")
    ? (value as HfTask)
    : "text-generation";
}

function paramSort(value: string | null): HubSort {
  return value !== null && value in sortLabels
    ? (value as HubSort)
    : "trendingScore";
}

/**
 * Browser is the default. Local models need no key and run immediately, so
 * opening on server models put a token wall in front of the one thing a
 * first-time visitor can actually use.
 */
function paramRuntime(value: string | null): Runtime {
  return value === "server" ? "server" : "browser";
}

/** useSearchParams needs a Suspense boundary to keep this page prerenderable. */
export default function ModelsPage() {
  return (
    <React.Suspense fallback={null}>
      <ModelsBrowser />
    </React.Suspense>
  );
}

function ModelsBrowser() {
  const openModel = useOpenModel();
  const { onOpen } = useModal();
  const params = useSearchParams();

  // Read once, on mount. Filters aren't written back to the URL — a link can
  // aim someone at a starting view without every dropdown change growing the
  // history stack.
  const [query, setQuery] = React.useState(() => params.get("q") ?? "");
  const [task, setTask] = React.useState<HfTask>(() => paramTask(params.get("task")));
  const [sort, setSort] = React.useState<HubSort>(() => paramSort(params.get("sort")));
  const [runtime, setRuntime] = React.useState<Runtime>(() =>
    paramRuntime(params.get("runtime"))
  );
  // Null until the first search answers, so the prerendered page says "Searching", not "No models found".
  const [found, setFound] = React.useState<Model[] | null>(null);
  const [cacheUsed, setCacheUsed] = React.useState(0);
  const searchRef = React.useRef<HTMLInputElement>(null);

  // Measured from transformers.js's own cache bucket, so it reports local
  // models specifically — not everything the origin has stored.
  const refreshCacheUsage = React.useCallback(() => {
    void listDownloads().then((models) => setCacheUsed(models.reduce((total, m) => total + m.bytes, 0)));
  }, []);

  // Mount only: the cache changes when a model is downloaded or removed, not
  // when a search returns — and walking it per keystroke was a full pass over
  // every cached weight file for a number that hadn't moved. (The "used" figure
  // refreshes on the next visit to the page after a download/removal.)
  React.useEffect(refreshCacheUsage, [refreshCacheUsage]);

  // ⌘K / Ctrl+K focuses search (⌘B is taken by the sidebar toggle).
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const { start: search, running } = useLatestRun(
    (signal, options: HubSearchOptions) => searchHubModels(options, signal),
    {
      debounceMs: 300,
      onResult: setFound,
      onError: (error) => {
        setFound((previous) => previous ?? []);
        toast.error("Model search failed", {
          description: error instanceof Error ? error.message : undefined,
        });
      },
    }
  );
  const results = found ?? [];
  const loading = running || found === null;

  React.useEffect(() => {
    // Server models must be provider-backed (otherwise they can't answer at
    // all); browser models must have ONNX weights.
    search({ query, task, sort, runtime, runnableOnly: true });
  }, [query, task, sort, runtime, search]);

  return (
    <Page
      title="Models"
      description={
        runtime === "browser"
          ? "Models that run on your GPU — no token, no credits."
          : "Browse Hugging Face models and pick one to chat with."
      }
      actions={
        <div className="flex flex-wrap items-center gap-stack-xs">
          {cacheUsed > 0 && (
            <p className="text-xs text-muted-foreground">{formatBytes(cacheUsed)} of models saved in this browser</p>
          )}
          <Button size="sm" variant="outline" onClick={() => onOpen("openLocalModel")}>
            <FolderAdd />
            Open your own model
          </Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-center gap-stack-xs">
        <div className="flex h-9 min-w-60 flex-1 items-center gap-2 rounded-control border px-3 text-muted-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
          <Search className="size-3.5 shrink-0" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search models"
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                className="h-9 gap-1.5 rounded-control px-3 text-sm font-normal"
              />
            }
          >
            {runtime === "browser" ? "Browser" : "Server"}
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-44">
            <DropdownMenuRadioGroup
              value={runtime}
              onValueChange={(value) => setRuntime(value as Runtime)}
            >
              <DropdownMenuRadioItem value="server">
                Server
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="browser">
                Browser
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                className="h-9 gap-1.5 rounded-control px-3 text-sm font-normal"
              />
            }
          >
            {taskLabel(task)}
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-72 w-64 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={task}
              onValueChange={(value) => setTask(value as HfTask)}
            >
              {hfTasks.map((t) => (
                <DropdownMenuRadioItem key={t} value={t}>
                  {taskLabel(t)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                className="h-9 gap-1.5 rounded-control px-3 text-sm font-normal"
              />
            }
          >
            {sortLabels[sort]}
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-44">
            <DropdownMenuRadioGroup
              value={sort}
              onValueChange={(value) => setSort(value as HubSort)}
            >
              {(Object.keys(sortLabels) as HubSort[]).map((s) => (
                <DropdownMenuRadioItem key={s} value={s}>
                  {sortLabels[s]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Only show the searching state on a cold list — otherwise the results
            stay put and dim, so the list never flashes empty mid-typing. */}
        {loading && results.length === 0 ? (
          <p className="py-empty-y text-center text-sm text-muted-foreground">
            Searching Hugging Face…
          </p>
        ) : results.length === 0 ? (
          <p className="py-empty-y text-center text-sm text-muted-foreground">
            No models found. Try a different search or filters.
          </p>
        ) : (
          <ul
            className={cn(
              "flex flex-col gap-stack-xs pb-stack-md transition-opacity duration-150 ease-out",
              loading && "opacity-50"
            )}
          >
            {results.map((model) => {
              if (model.runtime === "browser") {
                // Downloading is deliberate — see BrowserModelRow.
                return <BrowserModelRow key={model.id} model={model} onUse={openModel} />;
              }
              const verdict = canRun(model);
              return (
              <li
                key={model.id}
                className="flex items-center gap-3 rounded-lg border bg-card p-stack-sm transition-colors duration-150 hover:bg-muted/40"
              >
                <div className="grid min-w-0 flex-1 leading-tight">
                  <span className="truncate text-sm font-medium">
                    {model.id}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {model.description}
                  </span>
                </div>
                <span className="hidden shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground sm:inline">
                  {taskLabel(model.task)}
                </span>
                {/* Say WHY it's disabled, visibly — a `disabled` button swallows
                    its own title tooltip, so the reason has to live in the row. */}
                {!verdict.ok && (
                  <span className="hidden max-w-40 shrink-0 text-right text-xs text-muted-foreground md:inline">
                    {verdict.reason}
                  </span>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!verdict.ok}
                  onClick={() => openModel(model)}
                >
                  {openLabel(model.task)}
                </Button>
              </li>
              );
            })}
          </ul>
        )}
      </div>
    </Page>
  );
}
