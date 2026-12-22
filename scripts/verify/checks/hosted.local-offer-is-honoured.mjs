import assert from "node:assert/strict";

import { OLLAMA, downloadedSections, offeredPresets, openProviders, providerSection } from "../providers.mjs";

export const id = "hosted.local-offer-is-honoured";
export const feature = "hosted";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["27465e980ca058cdc685ccb8b7d2224e566cf0a2"];
export const files = [
  "components/modals/providers-modal.tsx",
  "app/models/downloaded/**",
  "app/api/chat-provider/**",
  "app/layout.tsx",
  "hooks/use-provider-store.ts",
  "lib/connection.ts",
  "lib/connection-policy.ts",
  "lib/deployment/**",
  "lib/provider-route.ts",
  "scripts/verify/providers.mjs",
];
export const asserts =
  "A production build opened on localhost offers Ollama, in Providers and on the Downloaded page, only if its server saves a localhost endpoint";

export async function run({ page, baseURL, evidence, fakeOpenAI }) {
  const local = await fakeOpenAI({ model: "fake-model" });
  const origin = `http://localhost:${new URL(baseURL).port}`;

  const sections = await downloadedSections(page, origin);
  evidence.note("Downloaded sections", sections);

  const dialog = await openProviders(page);
  const offered = await offeredPresets(dialog);
  evidence.note("presets offered", offered);

  const section = providerSection(dialog, "Chat provider");
  await section.locator("input").nth(0).fill(local.baseURL);
  await section.locator("input").nth(1).fill("fake-model");
  await section.getByRole("button", { name: "Save" }).click();
  const outcome = page.getByText(/^(Chat provider saved|Connection rejected)$/);
  await outcome.waitFor({ timeout: 20_000 });
  const saved = (await outcome.innerText()) === "Chat provider saved";
  const toast = (await page.locator("[data-sonner-toast]").first().innerText()).replace(/\s+/g, " ");
  await evidence.screenshot("saved-local-endpoint");
  evidence.note("saving a localhost endpoint", toast);

  const inProviders = offered["Chat provider"].some((label) => OLLAMA.test(label));
  const onDownloaded = sections.some((heading) => OLLAMA.test(heading));
  const verdict = `${saved ? "saves" : "refuses"} a localhost endpoint ("${toast}")`;
  assert.equal(inProviders, saved, `Providers ${inProviders ? "offers" : "hides"} Ollama, but Forge ${verdict}`);
  assert.equal(onDownloaded, saved, `the Downloaded page ${onDownloaded ? "offers" : "hides"} Ollama, but Forge ${verdict}`);
}
