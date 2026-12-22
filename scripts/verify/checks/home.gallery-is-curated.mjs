import assert from "node:assert/strict";

export const id = "home.gallery-is-curated";
export const feature = "home";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["9d5710759552c6731b2b9b5e4dc9a7772feb7e44"];
export const files = [
  "app/page.tsx",
  "app/layout.tsx",
  "components/chat/chat-placeholder.tsx",
  "components/hydration-gate.tsx",
  "hooks/use-model-store.ts",
  "lib/models.ts",
];
export const asserts = "A Hub model the user opened earlier (in a v1 persisted store) never shows in the landing gallery; the cards match a fresh profile's curated set";

const HUB_MODEL = {
  id: "verify-fixtures/hand-detector-bad-export",
  name: "Hand Detector (opened from the Hub)",
  description: "A Hub pick with a broken ONNX export",
  task: "object-detection",
  runtime: "browser",
};

function galleryCards(page) {
  return page
    .getByRole("heading", { name: "Test open models without the setup" })
    .locator("xpath=ancestor::div[1]/following-sibling::div[1]")
    .getByRole("button");
}

/** The store rehydrates in a mount effect, so read until two consecutive reads agree after the network settles. */
async function settledCardTexts(page) {
  await page.waitForLoadState("networkidle");
  let previous = null;
  for (let i = 0; i < 20; i++) {
    const texts = await galleryCards(page).allInnerTexts();
    const current = JSON.stringify(texts);
    if (current === previous) return texts.map((t) => t.replace(/\s+/g, " ").trim());
    previous = current;
    await page.waitForTimeout(300);
  }
  throw new Error("the gallery kept changing for 6s");
}

export async function run({ page, evidence }) {
  await page.goto("/");
  const curated = await settledCardTexts(page);
  assert.ok(curated.length > 0, "a fresh profile shows the curated gallery");
  await evidence.screenshot("fresh");

  await page.evaluate((model) => {
    localStorage.setItem("forge-models", JSON.stringify({ state: { models: [model], selectedModel: model }, version: 1 }));
  }, HUB_MODEL);
  await page.reload();
  const seeded = await settledCardTexts(page);
  await evidence.screenshot("seeded");
  evidence.note("curated", curated);
  evidence.note("withOpenedHubModel", seeded);

  assert.ok(!seeded.some((t) => t.includes(HUB_MODEL.name)), `the opened Hub model "${HUB_MODEL.name}" is not a gallery card (cards: ${seeded.length})`);
  assert.deepEqual(seeded, curated, "the gallery with an opened Hub model equals the fresh curated gallery");
}
