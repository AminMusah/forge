import assert from "node:assert/strict";

import { curatedBrowserModels, mb, realDownload, shownSizes, supportedModelTypes, withinTolerance } from "../catalog.mjs";

export const id = "catalog.curated-models";
export const feature = "models";
export const layer = "catalog";
export const mode = "node";
export const guards = [];
export const files = [
  "lib/models.ts",
  "lib/tasks.ts",
  "lib/browser-models/**",
  "package.json",
  "pnpm-lock.yaml",
];
export const asserts = "Every curated browser model's architecture is one transformers.js builds, its pipeline files exist on the Hub, and every size Forge shows for it is within 10% of those files' total";
export const hub = true;
export const retries = 3;
export const timeoutMs = 300_000;

export async function run({ evidence }) {
  const [models, types] = await Promise.all([curatedBrowserModels(), supportedModelTypes()]);
  const shown = shownSizes(models);
  const problems = [];
  const measured = {};
  for (const model of models) {
    const real = await realDownload(model.spec);
    measured[model.id] = {
      modelType: real.modelType,
      real: mb(real.bytes),
      shown: shown[model.id].map((s) => `${s.text} (${s.where})`),
      files: real.files.map((f) => `${f.file}=${f.exists ? f.size : "missing"}`),
    };
    if (!types.has(real.modelType)) problems.push(`${model.id}: model_type "${real.modelType}" is not in AutoModel.MODEL_CLASS_MAPPINGS`);
    for (const f of real.files.filter((f) => !f.exists)) problems.push(`${model.id}: pipeline file ${f.file} does not exist on the Hub`);
    if (shown[model.id].length === 0) problems.push(`${model.id}: Forge shows no download size for it`);
    for (const s of shown[model.id]) {
      if (!withinTolerance(s.bytes, real.bytes)) {
        problems.push(`${model.id}: ${s.where} says "${s.text}", the files total ${mb(real.bytes)} (${Math.round((s.bytes / real.bytes - 1) * 100)}%)`);
      }
    }
  }
  evidence.note("models", measured);
  assert.ok(problems.length === 0, `curated catalog disagrees with transformers.js:\n${problems.join("\n")}`);
}
