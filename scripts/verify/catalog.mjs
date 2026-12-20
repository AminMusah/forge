import { importApp } from "./harness.mjs";

const MiB = 1024 * 1024;
export const SIZE_TOLERANCE = 0.1;

let library;

/** transformers.js in Node: the same ModelRegistry the browser build ships, with the same file rules. */
export async function transformers() {
  library ??= import("@huggingface/transformers").then((t) => {
    t.env.allowLocalModels = false;
    return t;
  });
  return library;
}

export async function supportedModelTypes() {
  const { AutoModel } = await transformers();
  return new Set(AutoModel.MODEL_CLASS_MAPPINGS.flatMap((mapping) => [...mapping.keys()]));
}

/** The curated browser models, each with the LoadSpec the app hands pipeline() and ModelRegistry. */
export async function curatedBrowserModels() {
  const [{ defaultModels }, { loadSpecFor }] = await Promise.all([importApp("lib/models.ts"), importApp("lib/browser-models/index.ts")]);
  return defaultModels.filter((m) => m.runtime === "browser").map((m) => ({ ...m, spec: loadSpecFor(m) }));
}

/**
 * Every file pipeline() fetches for this model, with its size. get_pipeline_files reads the
 * model's real config.json, so external-data chunks (.onnx_data) are included.
 */
export async function realDownload({ task, modelId, dtype, device }) {
  const { AutoConfig, ModelRegistry } = await transformers();
  // Fetching the config first turns a Hub outage into a thrown error (retried) rather than
  // files that look missing (a failed assertion).
  const config = await AutoConfig.from_pretrained(modelId);
  const names = await ModelRegistry.get_pipeline_files(task, modelId, { dtype, device });
  const files = await Promise.all(
    names.map(async (file) => {
      const meta = await ModelRegistry.get_file_metadata(modelId, file);
      return { file, exists: meta.exists, size: meta.size ?? 0 };
    })
  );
  return { modelType: config.model_type, files, bytes: files.reduce((total, f) => total + f.size, 0) };
}

/** "483 MB download", "~400MB first use", "2.7GB": sizes as Forge writes them, in binary units like formatBytes. */
export function sizesIn(text) {
  return [...text.matchAll(/(\d+(?:\.\d+)?)\s?(MB|GB)\b/g)].map((m) => ({
    text: m[0],
    bytes: Number(m[1]) * (m[2] === "GB" ? 1024 * MiB : MiB),
  }));
}

export function mb(bytes) {
  return `${(bytes / MiB).toFixed(1)} MiB`;
}

export function withinTolerance(shown, real) {
  return Math.abs(shown - real) <= real * SIZE_TOLERANCE;
}

/**
 * Every download size a user is shown for a curated model: `downloadBytes`, which the landing
 * card renders, and any size written into its description.
 */
export function shownSizes(models) {
  return Object.fromEntries(
    models.map((m) => [
      m.id,
      [
        ...(m.downloadBytes ? [{ text: mb(m.downloadBytes), bytes: m.downloadBytes, where: "downloadBytes (lib/models.ts)" }] : []),
        ...sizesIn(m.description ?? "").map((s) => ({ ...s, where: "description (lib/models.ts)" })),
      ],
    ])
  );
}
