import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { playgroundChat } from "../playground.mjs";

export const id = "models.persisted-catalog";
export const feature = "models";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["69f7771dddcd164dd1be1ef33750c539dbb35ce6"];
export const files = [
  "hooks/use-model-store.ts",
  "lib/models.ts",
  "components/chat/chat-placeholder.tsx",
  "components/chat/model-chip.tsx",
  "components/chat/playground-view.tsx",
  "components/hydration-gate.tsx",
  "lib/playground/share.ts",
  "lib/persisted.ts",
];
export const asserts =
  "When a v1 store holds an old copy of a curated model, the user sees today's lib/models.ts values on the landing card, in the model picker and in the dtype its playground shares, keeps the Hub model they opened, and the store is migrated to version 2";

const OPENED_HUB_MODEL = {
  id: "verify-fixtures/opened-hub-detector",
  name: "Opened Hub Detector",
  description: "A model the user opened from Hub search",
  task: "object-detection",
  runtime: "browser",
  dtype: "q4",
};

/** The landing cards say "Needs WebGPU" without an adapter, and CI has none; the card text is what this check reads. */
function stubWebGPU() {
  if ("gpu" in navigator) return;
  const adapter = { features: new Set(), limits: {}, info: {}, requestDevice: () => new Promise(() => {}) };
  Object.defineProperty(Navigator.prototype, "gpu", {
    configurable: true,
    get: () => ({ requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" }),
  });
}

function galleryCard(page, name) {
  return page
    .getByRole("heading", { name: "Test open models without the setup" })
    .locator("xpath=ancestor::div[1]/following-sibling::div[1]")
    .getByRole("button")
    .filter({ hasText: name });
}

/** The store rehydrates in a mount effect, so read until two consecutive reads agree after the network settles. */
async function settledText(page, locator) {
  await page.waitForLoadState("networkidle");
  let previous = null;
  for (let i = 0; i < 20; i++) {
    const current = (await locator.allInnerTexts()).join("\n").replace(/\s+/g, " ").trim();
    if (current && current === previous) return current;
    previous = current;
    await page.waitForTimeout(300);
  }
  throw new Error(`${locator} kept changing for 6s`);
}

/** Headless Chrome may refuse the clipboard; keep what the app copies so the check reads the link it shares. */
function recordClipboard() {
  window.__copied = [];
  Object.defineProperty(Navigator.prototype, "clipboard", {
    configurable: true,
    get: () => ({ writeText: async (text) => void window.__copied.push(text), readText: async () => window.__copied.at(-1) ?? "" }),
  });
}

export async function run({ page, context, evidence }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const { parseShareFragment } = await importApp("lib/playground/share.ts");
  const curated = defaultModels.find((m) => m.task === "image-segmentation" && m.runtime === "browser");
  const chat = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  const stale = { ...curated, description: "Segments images (an old copy)", dtype: "fp32", downloadBytes: 1, order: 99 };
  assert.notEqual(stale.dtype, curated.dtype, "the stale copy's dtype differs from the curated one");

  await context.addInitScript(stubWebGPU);
  await context.addInitScript(recordClipboard);
  await page.goto("/");
  await page.evaluate(
    ({ models, chats }) => {
      localStorage.setItem("forge-models", JSON.stringify({ state: { models, selectedModel: models[0] }, version: 1 }));
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
    },
    { models: [stale, OPENED_HUB_MODEL], chats: [playgroundChat(curated)] }
  );
  await page.reload();

  const problems = [];
  const card = await settledText(page, galleryCard(page, curated.name));
  evidence.note("card", card);
  if (!card.includes(curated.description)) problems.push(`the landing card shows "${card}", not lib/models.ts's description "${curated.description}"`);
  await evidence.screenshot("home");

  await galleryCard(page, chat.name).click();
  await page.getByRole("button", { name: chat.name }).click();
  const items = page.getByRole("menuitem");
  await items.first().waitFor();
  const segformerItem = (await items.filter({ hasText: curated.name }).innerText()).replace(/\s+/g, " ").trim();
  evidence.note("picker", segformerItem);
  await evidence.screenshot("picker");
  if (!segformerItem.includes(curated.description)) problems.push(`the picker shows "${segformerItem}", not lib/models.ts's description "${curated.description}"`);
  if ((await items.filter({ hasText: OPENED_HUB_MODEL.name }).count()) !== 1) problems.push(`the opened Hub model "${OPENED_HUB_MODEL.name}" is missing from the picker`);
  await page.keyboard.press("Escape");

  await page.goto(`/c/${playgroundChat(curated).id}`);
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByText("Share link copied").waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const shared = await parseShareFragment(new URL(link).hash);
  evidence.note("shared dtype", shared?.dtype);
  if (shared?.dtype !== curated.dtype) problems.push(`the playground shares dtype ${shared?.dtype}, not lib/models.ts's ${curated.dtype}`);

  const version = await page.evaluate(() => JSON.parse(localStorage.getItem("forge-models") ?? "{}").version);
  evidence.note("store version", version);
  if (version !== 2) problems.push(`the persisted model store is version ${version}, not 2`);

  assert.deepEqual(problems, [], problems.join("\n"));
}
