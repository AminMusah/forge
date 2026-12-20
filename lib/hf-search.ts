import { hfTasks, taskSpec, type HfTask } from "@/lib/tasks";
import { probeHubModel } from "@/lib/browser-models";
import type { Model } from "@/lib/types";

interface HubModelResult {
  id: string;
  downloads?: number;
  likes?: number;
  pipeline_tag?: string;
  tags?: string[];
  siblings?: Array<{ rfilename: string }>;
  config?: unknown;
  inferenceProviderMapping?: Array<{ provider: string; status: string }>;
}

export type Runtime = "server" | "browser";

export type HubSort = "trendingScore" | "downloads" | "likes" | "createdAt";

export interface HubSearchOptions {
  query?: string;
  /** Maps to pipeline_tag. */
  task?: HfTask;
  sort?: HubSort;
  /** Restrict to models runnable via Inference Providers. */
  runnableOnly?: boolean;
  /** "browser" searches models that can run locally via transformers.js. */
  runtime?: Runtime;
  limit?: number;
}

const compact = new Intl.NumberFormat("en", { notation: "compact" });

/** Searches the Hugging Face Hub (no auth needed for search itself). */
export async function searchHubModels(
  options: HubSearchOptions = {},
  signal?: AbortSignal
): Promise<Model[]> {
  const {
    query = "",
    task = "text-generation",
    sort = "trendingScore",
    runnableOnly = true,
    runtime = "server",
    limit = 20,
  } = options;

  const isBrowser = runtime === "browser";

  const params = new URLSearchParams({
    pipeline_tag: task,
    sort,
    limit: String(limit),
  });
  for (const field of [
    "downloads",
    "likes",
    "pipeline_tag",
    "tags",
    // What a browser model can run comes free with the search: no request per result.
    ...(isBrowser ? ["siblings", "config"] : ["inferenceProviderMapping"]),
  ]) {
    params.append("expand[]", field);
  }
  if (query.trim()) params.set("search", query.trim());

  if (isBrowser) {
    // Only models with ONNX weights can run locally via transformers.js.
    params.append("filter", "onnx");
    params.set("library", "transformers.js");
  } else if (runnableOnly) {
    params.set("inference_provider", "all");
  }

  const spec = task ? taskSpec(task) : null;
  if (spec?.surface === "chat") {
    for (const filter of spec.hubFilters ?? []) params.append("filter", filter);
  }

  const res = await fetch(`https://huggingface.co/api/models?${params}`, {
    signal,
  });
  if (!res.ok) throw new Error(`Hugging Face search failed (${res.status})`);
  const results = (await res.json()) as HubModelResult[];

  const models = await Promise.all(
    results.map(async (m): Promise<Model | null> => {
      const modelTask = (hfTasks as readonly string[]).includes(m.pipeline_tag ?? "")
        ? (m.pipeline_tag as HfTask)
        : task;
      // A browser model transformers.js can't load fails only AFTER the user has
      // sat through the download, so drop it here.
      const probe = isBrowser
        ? await probeHubModel(modelTask, {
            id: m.id,
            siblings: (m.siblings ?? []).map((s) => s.rfilename),
            config: m.config,
          })
        : null;
      if (probe && !probe.ok) return null;

      const liveProviders = (m.inferenceProviderMapping ?? [])
        .filter((p) => p.status === "live")
        .map((p) => p.provider);

      return {
        id: m.id,
        name: m.id.split("/").pop() ?? m.id,
        description: `${m.id.split("/")[0]} · ${compact.format(m.downloads ?? 0)} downloads · ${compact.format(m.likes ?? 0)} likes`,
        task: modelTask,
        runtime,
        dtype: probe?.dtype,
        dtypes: probe?.dtypes,
        // Pin single-provider models; multi-provider models keep auto-routing.
        provider: liveProviders.length === 1 ? liveProviders[0] : undefined,
        // Hub tags under-report reasoning models, so this only seeds the flag;
        // the store learns the rest from the first </think> it sees.
        reasoning: (m.tags ?? []).includes("reasoning") || undefined,
      };
    })
  );
  return models.filter((m): m is Model => m !== null);
}
