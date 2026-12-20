import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, curatedPlaygroundModels, openPlayground, runInPlayground, seedPlaygrounds } from "../playground.mjs";

export const id = "playground-wasm-segformer";
export const feature = "playground";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const hub = true;
export const retries = 3;
export const guards = [];
export const files = [
  "lib/browser-model.worker.ts",
  "lib/worker-client.ts",
  "lib/output-shape.ts",
  "lib/models.ts",
  "lib/tasks.ts",
  "lib/model-cache.ts",
  "lib/playground/**",
  "components/chat/playground-view.tsx",
  "scripts/verify/playground.mjs",
  "scripts/verify/fixtures/**",
  "package.json",
  "pnpm-lock.yaml",
];
export const asserts =
  "With no GPU, the curated SegFormer runs on WASM through the iframe's forge.run, the bridge and the real worker, and its output matches the image-segmentation Shape";
export const timeoutMs = 10 * 60_000;

export async function run({ page, context, evidence }) {
  const { checkShape } = await importApp("lib/output-shape.ts");
  const segmenter = (await curatedPlaygroundModels()).find((c) => c.model.task === "image-segmentation");
  assert.ok(segmenter, "lib/models.ts curates no image-segmentation model for this check to run");
  const { model, shape } = segmenter;
  const urlFor = await seedPlaygrounds(context, [model]);

  const frame = await openPlayground(page, `${urlFor(model)}?forge-device=wasm`);
  const started = Date.now();
  const { output, error, code } = await runInPlayground(frame, FIXTURE_INPUTS[model.task]());
  evidence.note("model", model.id);
  evidence.note("run ms (load + inference)", Date.now() - started);
  assert.notEqual(code, "output-contract", `The worker refused SegFormer's WASM output as breaking the image-segmentation Shape: ${error}`);
  if (error) throw new Error(`forge.run rejected on WASM: ${error}`);
  evidence.note("labels", output.map?.((s) => s.label));

  const problems = checkShape(shape, output);
  assert.deepEqual(problems, [], `SegFormer's WASM output broke the image-segmentation Shape:\n${problems.slice(0, 5).join("\n")}`);
  assert.ok(output.length > 0, "SegFormer returned no segments for the fixture image");
}
