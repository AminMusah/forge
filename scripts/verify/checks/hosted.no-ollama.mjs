import assert from "node:assert/strict";

import { OLLAMA, downloadedSections, offeredPresets, openProviders } from "../providers.mjs";

export const id = "hosted.no-ollama";
export const feature = "hosted";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["82f6b470050b1c30366f053d2a759977343bdd4e", "1d3e3364a85c9eaf3610d42c84f24d6ecb875c57"];
export const files = [
  "components/modals/providers-modal.tsx",
  "app/models/downloaded/**",
  "lib/connection.ts",
  "lib/deployment/**",
  "app/layout.tsx",
  "scripts/verify/providers.mjs",
];
export const asserts =
  "On a deploy, where the user's localhost is out of reach, neither section of the Providers dialog offers Ollama and the Downloaded page has no Ollama section";

export async function run({ page, evidence }) {
  await page.goto("/");
  const offered = await offeredPresets(await openProviders(page));
  await evidence.screenshot("providers");
  evidence.note("presets offered", offered);

  const sections = await downloadedSections(page);
  await evidence.screenshot("downloaded");
  evidence.note("Downloaded sections", sections);

  for (const [title, labels] of Object.entries(offered)) {
    assert.ok(!labels.some((label) => OLLAMA.test(label)), `${title} offers Ollama on a deploy: ${labels.join(", ")}`);
  }
  assert.ok(!sections.some((heading) => OLLAMA.test(heading)), `the Downloaded page has an Ollama section on a deploy: ${sections.join(", ")}`);
}
