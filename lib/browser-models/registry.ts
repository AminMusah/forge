import type { PretrainedConfig } from "@huggingface/transformers";

import { dtypePlan, type HfTask } from "@/lib/tasks";

import { release } from "./client";
import { modelOf } from "./local-id";
import { CACHE_NAME, cachedName, transformers } from "./runtime";
import { DEFAULT_DTYPE, DTYPES, type Dtype, type LoadSpec } from "./spec";

let modelTypes: Promise<Set<string>> | null = null;

/** Every architecture the installed transformers.js can build, read from the library so it tracks upgrades. */
function supportedModelTypes(): Promise<Set<string>> {
  modelTypes ??= transformers()
    .then(
      ({ AutoModel }) =>
        // AutoModel.supports() can't answer this: it says yes to everything,
        // because AutoModel falls back to a base class.
        new Set(AutoModel.MODEL_CLASS_MAPPINGS!.flatMap((mapping) => [...mapping.keys()]))
    )
    .catch((error: unknown) => {
      modelTypes = null;
      throw error;
    });
  return modelTypes;
}

export type ProbeRejection = "no-config" | "unsupported-architecture" | "no-graphs-for-task";

export type Probe = { ok: true; dtypes: Dtype[]; dtype: Dtype } | { ok: false; reason: ProbeRejection };

/**
 * Whether a Hub search result can run, from what the search already returned
 * (expand[]=siblings,config), with no request of its own. A dtype is offered
 * when every ONNX graph transformers.js would load for it is in the repo. The
 * search's config has no transformers.js_config, so this can't see external
 * data chunks: it proves a dtype exists, never what it costs (downloadState does).
 */
export async function probeHubModel(task: HfTask, hub: { id: string; siblings: string[]; config: unknown }): Promise<Probe> {
  const config = hub.config as { model_type?: string } | undefined;
  if (!config?.model_type) return { ok: false, reason: "no-config" };
  const [{ ModelRegistry }, types] = await Promise.all([transformers(), supportedModelTypes()]);
  if (!types.has(config.model_type)) return { ok: false, reason: "unsupported-architecture" };

  const inRepo = new Set(hub.siblings);
  const dtypes: Dtype[] = [];
  for (const dtype of DTYPES) {
    const files = await ModelRegistry.get_model_files(hub.id, {
      config: config as unknown as PretrainedConfig,
      dtype: dtypePlan(task, dtype),
      device: "webgpu",
    });
    const graphs = files.filter((file) => file.endsWith(".onnx"));
    if (graphs.length > 0 && graphs.every((file) => inRepo.has(file))) dtypes.push(dtype);
  }
  if (dtypes.length === 0) return { ok: false, reason: "no-graphs-for-task" };
  return { ok: true, dtypes, dtype: dtypes.includes(DEFAULT_DTYPE) ? DEFAULT_DTYPE : dtypes[0] };
}

export interface DownloadState {
  /** Every file the pipeline needs is in the cache. */
  present: boolean;
  /** What the pipeline downloads in total, external-data chunks included. */
  bytes: number;
}

/**
 * Costs about a second and a request per file for a model not yet cached, so
 * call it for a row the user can see or clicked, never per search result.
 */
export async function downloadState(spec: LoadSpec, signal: AbortSignal): Promise<DownloadState> {
  const { ModelRegistry } = await transformers();
  const { revision } = spec;
  const options = { dtype: spec.dtype, device: spec.device, revision };
  const present = await ModelRegistry.is_pipeline_cached(spec.task, spec.filesId, options);
  signal.throwIfAborted();
  // Reads the model's real config.json, so .onnx_data chunks are listed.
  const files = await ModelRegistry.get_pipeline_files(spec.task, spec.filesId, options);
  signal.throwIfAborted();
  const sizes = await Promise.all(files.map((file) => ModelRegistry.get_file_metadata(spec.filesId, file, { revision })));
  signal.throwIfAborted();
  return { present, bytes: sizes.reduce((total, meta) => total + (meta.size ?? 0), 0) };
}

/** The model a cached file belongs to. */
function cachedModel(url: string): string | null {
  const name = cachedName(url);
  return name && modelOf(name);
}

async function openCache(): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** Cached weights always carry the Hub's content-length; reading the body to count it would pull it into memory. */
const sizeOf = (response: Response | undefined) => Number(response?.headers.get("content-length") ?? 0);

/**
 * Deletes every cached file of the model, under any revision or dtype, then
 * frees the worker's warm copy. Sweeping by URL rather than asking
 * transformers.js which files a pipeline needs also removes files no current
 * plan names (another dtype, an older export) and works for a model whose task
 * is unknown. Safe to repeat.
 */
export async function removeDownload(modelId: string): Promise<void> {
  const cache = await openCache();
  if (cache) {
    const keys = await cache.keys();
    await Promise.all(keys.filter((key) => cachedModel(key.url) === modelId).map((key) => cache.delete(key)));
  }
  await release(modelId);
}

/** Deletes the cached files of every version of a Hub model but one, so an updated shared model doesn't take the space twice. */
export async function dropOtherVersions(modelId: string, revision: string): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  const stale = (await cache.keys()).filter(({ url }) => cachedModel(url) === modelId && !url.includes(`/resolve/${revision}/`));
  await Promise.all(stale.map((key) => cache.delete(key)));
}

/** Every model with files in the cache, largest first. Read from the cache itself, so orphans show up. */
export async function listDownloads(): Promise<{ modelId: string; bytes: number }[]> {
  const cache = await openCache();
  if (!cache) return [];
  const byModel = new Map<string, number>();
  for (const key of await cache.keys()) {
    const modelId = cachedModel(key.url);
    if (modelId) byModel.set(modelId, (byModel.get(modelId) ?? 0) + sizeOf(await cache.match(key)));
  }
  return Array.from(byModel, ([modelId, bytes]) => ({ modelId, bytes })).sort((a, b) => b.bytes - a.bytes);
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "—";
  const mb = bytes / 1024 / 1024;
  if (mb < 1) return `${Math.ceil(bytes / 1024)}KB`;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)}GB` : `${Math.round(mb)}MB`;
}
