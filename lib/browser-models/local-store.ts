import { ForgeError } from "@/lib/forge-error";

import { release } from "./client";
import { modelOf, newFilesId, newLocalId } from "./local-id";
import { CACHE_NAME, cachedFile, cachedName } from "./runtime";

/** A model's files by their path in the repo layout transformers.js reads ("onnx/model_q4.onnx"). */
export type LocalFiles = ReadonlyMap<string, Blob>;

export interface SavedCopy {
  modelId: string;
  /** Goes on the Model: loadSpecFor() reads it. */
  filesId: string;
}

export interface Save {
  signal: AbortSignal;
  /** The share of the bytes saved, 0 to 1. */
  onProgress?(share: number): void;
  /** Saves a new copy of this model instead of a new model. The one in use stays until dropOldCopies(). */
  modelId?: string;
}

/** Room the browser says is left for Forge. Null when it won't say. */
export async function spaceLeft(): Promise<number | null> {
  const { quota, usage } = (await navigator.storage?.estimate?.().catch(() => null)) ?? {};
  return quota === undefined || usage === undefined ? null : quota - usage;
}

/**
 * How much memory a model takes while it loads, next to its size. A 483 MB chat
 * model took 3.8 GB on a laptop with an integrated GPU, which shares the memory.
 */
const MEMORY_PER_BYTE = 8;

/** Whether loading a model of this size may be too much for the device. Browsers that don't tell their memory count as 8 GB. */
export function mayNotFit(bytes: number): boolean {
  const { deviceMemory = 8 } = navigator as Navigator & { deviceMemory?: number };
  return bytes * MEMORY_PER_BYTE > deviceMemory * 1024 ** 3;
}

/**
 * Copies a model's files into the bucket transformers.js reads, under the
 * address it asks for them at, so a local model loads, lists and is removed like
 * a downloaded one. All of them are saved or none.
 */
export async function saveLocalFiles(files: LocalFiles, { signal, onProgress, modelId = newLocalId() }: Save): Promise<SavedCopy> {
  signal.throwIfAborted();
  const filesId = newFilesId(modelId);
  const total = [...files.values()].reduce((sum, { size }) => sum + size, 0);
  const left = await spaceLeft();
  if (left !== null && left < total) throw new ForgeError("no-space");
  // Without this a browser short of disk may clear what it saved. It may say no, and the save goes on.
  await navigator.storage?.persist?.().catch(() => false);

  const cache = await caches.open(CACHE_NAME);
  let saved = 0;
  try {
    for (const [path, file] of files) {
      const counted = file.stream().pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, controller) {
            saved += chunk.byteLength;
            onProgress?.(total ? saved / total : 1);
            controller.enqueue(chunk);
          },
        }),
        { signal }
      );
      await cache.put(cachedFile(filesId, path), new Response(counted, { headers: { "content-length": String(file.size) } }));
    }
    signal.throwIfAborted();
  } catch (error) {
    await dropCopies((name) => name === filesId);
    signal.throwIfAborted();
    if (error instanceof DOMException && error.name === "QuotaExceededError") throw new ForgeError("no-space", error.message);
    // The file moved, or was rewritten, after the user picked it.
    throw new ForgeError("unreadable-file", String(error));
  }
  return { modelId, filesId };
}

/** A saved copy's files, by their path in the repo layout. */
export async function savedFiles(filesId: string): Promise<LocalFiles> {
  const cache = await caches.open(CACHE_NAME);
  const root = cachedFile(filesId, "");
  const files = new Map<string, Blob>();
  for (const key of await cache.keys()) {
    if (!key.url.startsWith(root)) continue;
    const saved = await cache.match(key);
    if (saved) files.set(decodeURIComponent(key.url.slice(root.length)), await saved.blob());
  }
  if (files.size === 0) throw new ForgeError("files-gone");
  return files;
}

/** The labels a saved classifier answers with, from its config.json. Empty when it names none. */
export async function labelsOf({ filesId }: Pick<SavedCopy, "filesId">): Promise<string[]> {
  const cache = await caches.open(CACHE_NAME);
  const config = await (await cache.match(cachedFile(filesId, "config.json")))?.json();
  return Object.values(config?.id2label ?? {}).filter((label) => typeof label === "string");
}

/** Deletes every copy of the model but the one named, and the warm one with it. For after the catalog points at the new copy. */
export async function dropOldCopies({ modelId, filesId }: SavedCopy): Promise<void> {
  await dropCopies((name) => name !== filesId && modelOf(name) === modelId);
  await release(modelId);
}

async function dropCopies(dropped: (filesId: string) => boolean): Promise<void> {
  const cache = await caches.open(CACHE_NAME);
  const keys = await cache.keys();
  await Promise.all(
    keys.map((key) => {
      const name = cachedName(key.url);
      return name !== null && dropped(name) && cache.delete(key);
    })
  );
}
