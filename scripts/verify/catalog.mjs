import fs from "node:fs";
import path from "node:path";

import { HARNESS_ROOT, importApp } from "./harness.mjs";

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

/** The curated browser models with the dtype plan the worker hands pipeline() for each. */
export async function curatedBrowserModels() {
  const [{ defaultModels }, { DEFAULT_DTYPE }, { dtypePlan }] = await Promise.all([
    importApp("lib/models.ts"),
    importApp("lib/model-cache.ts"),
    importApp("lib/tasks.ts"),
  ]);
  return defaultModels
    .filter((m) => m.runtime === "browser")
    .map((m) => ({ ...m, plan: dtypePlan(m.task, m.dtype ?? DEFAULT_DTYPE) }));
}

/**
 * Every file pipeline() fetches for this model, with its size. get_pipeline_files reads the
 * model's real config.json, so external-data chunks (.onnx_data) are included.
 */
export async function realDownload(task, modelId, plan) {
  const { AutoConfig, ModelRegistry } = await transformers();
  // Fetching the config first turns a Hub outage into a thrown error (retried) rather than
  // files that look missing (a failed assertion).
  const config = await AutoConfig.from_pretrained(modelId);
  const names = await ModelRegistry.get_pipeline_files(task, modelId, { dtype: plan, device: "webgpu" });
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
 * Every download size a user is shown for a curated model, wherever it is written today: the
 * landing card's size line (DEMO_ORDER in chat-placeholder.tsx) and any size in its description.
 */
export async function shownSizes(models) {
  const cardSizes = await demoOrderSizes();
  return Object.fromEntries(
    models.map((m) => [
      m.id,
      [
        ...sizesIn(cardSizes.get(m.id) ?? "").map((s) => ({ ...s, where: "landing card size (DEMO_ORDER)" })),
        ...sizesIn(m.description ?? "").map((s) => ({ ...s, where: "description (lib/models.ts)" })),
      ],
    ])
  );
}

async function demoOrderSizes() {
  const file = path.join(HARNESS_ROOT, "components/chat/chat-placeholder.tsx");
  const { default: ts } = await import("typescript");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let order;
  source.forEachChild(function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "DEMO_ORDER") order = node.initializer;
    else node.forEachChild(visit);
  });
  if (!order || !ts.isArrayLiteralExpression(order)) {
    throw new Error("DEMO_ORDER is gone from components/chat/chat-placeholder.tsx; read the shown sizes from where they live now");
  }
  const sizes = new Map();
  for (const entry of order.elements) {
    const field = (name) => entry.properties.find((p) => p.name.getText() === name)?.initializer.text;
    sizes.set(field("id"), field("size"));
  }
  return sizes;
}
