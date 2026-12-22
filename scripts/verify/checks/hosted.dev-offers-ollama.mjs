import assert from "node:assert/strict";

import { OLLAMA, downloadedSections, offeredPresets, openProviders } from "../providers.mjs";

export const id = "hosted.dev-offers-ollama";
export const feature = "hosted";
export const layer = "ci";
export const mode = "local";
export const guards = [];
export const files = [
  "components/modals/providers-modal.tsx",
  "app/models/downloaded/**",
  "app/layout.tsx",
  "lib/connection.ts",
  "lib/connection-policy.ts",
  "lib/deployment/**",
  "scripts/verify/providers.mjs",
];
export const asserts =
  "Under next dev on localhost, where the user's own Ollama works, both sections of the Providers dialog offer it and the Downloaded page has its section";

export async function run({ page, evidence }) {
  const sections = await downloadedSections(page);
  evidence.note("Downloaded sections", sections);
  const offered = await offeredPresets(await openProviders(page));
  evidence.note("presets offered", offered);
  await evidence.screenshot("providers");

  for (const [title, labels] of Object.entries(offered)) {
    assert.ok(labels.some((label) => OLLAMA.test(label)), `${title} does not offer Ollama under next dev: ${labels.join(", ")}`);
  }
  assert.ok(sections.some((heading) => OLLAMA.test(heading)), `the Downloaded page has no Ollama section under next dev: ${sections.join(", ")}`);
}
