import assert from "node:assert/strict";

import { curatedBrowserModels, mb, realDownload, sizesIn, withinTolerance } from "../catalog.mjs";
import { importApp } from "../harness.mjs";

export const id = "models.size-is-real";
export const feature = "models";
export const layer = "ci";
export const mode = "hosted";
export const guards = [];
export const files = [
  "app/models/**",
  "components/models/**",
  "components/chat/chat-placeholder.tsx",
  "lib/hf-search.ts",
  "lib/model-cache.ts",
  "lib/models.ts",
  "lib/tasks.ts",
  "package.json",
];
export const asserts = "A /models search row for a model with external data (.onnx_data) shows at least its real download; curated landing cards show sizes within 10% of their files; sizes are looked up only for rows on screen";
export const hub = true;
export const retries = 3;
export const timeoutMs = 300_000;
// TODO(link 6, refactor(models)): red today. Search rows HEAD a guessed graph filename, so
// SmolLM3's 2.7 GB shows as 0MB, and three curated cards show wrong sizes. Link 6 sizes rows with
// get_pipeline_files + get_file_metadata and cards with `downloadBytes`, then deletes this line.
export const gating = false;

const EXTERNAL_DATA = { id: "HuggingFaceTB/SmolLM3-3B-ONNX", task: "text-generation", query: "SmolLM3-3B-ONNX" };
const SIZE_TEXT = /^\d+(?:\.\d+)?(?:MB|GB)$/;
const HUB_ID = /^[\w.-]+\/[\w.-]+$/;
const RESOLVE = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\//;

export async function run({ page, context, evidence }) {
  // The CI runner has no WebGPU, and the landing cards replace their size with "Needs WebGPU".
  await context.addInitScript(() => {
    if ("gpu" in navigator) return;
    const adapter = { features: new Set(), limits: {}, info: {}, requestDevice: () => new Promise(() => {}) };
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => ({ requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" }),
    });
  });
  const lookups = [];
  context.on("request", (request) => {
    const match = RESOLVE.exec(request.url());
    if (match) lookups.push(match[1]);
  });

  const problems = [];
  const [{ DEFAULT_DTYPE }, { dtypePlan }] = await Promise.all([importApp("lib/model-cache.ts"), importApp("lib/tasks.ts")]);

  // Short enough that some result rows start off screen, so an up-front lookup per row shows up.
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.goto("/models?runtime=browser");
  const rows = modelRows(page);
  await rows.first().waitFor({ timeout: 60_000 });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2_000);
  const listed = await rowIds(page);
  const visible = listed.filter((r) => r.visible).map((r) => r.id);
  const lookedUp = [...new Set(lookups)];
  await evidence.screenshot("search-rows");
  evidence.note("rowsListed", listed.length);
  evidence.note("rowsVisible", visible);
  evidence.note("modelsLookedUp", lookedUp);
  const offscreen = lookedUp.filter((id) => !visible.includes(id));
  if (offscreen.length || lookedUp.length > visible.length) {
    problems.push(`sizes were looked up for ${lookedUp.length} models with ${visible.length} rows on screen; off screen: ${offscreen.join(", ") || "none"}`);
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByPlaceholder("Search models").fill(EXTERNAL_DATA.query);
  const row = rows.filter({ has: page.getByText(EXTERNAL_DATA.id, { exact: true }) });
  await row.waitFor({ timeout: 60_000 });
  const sizeText = await row
    .getByText(SIZE_TEXT)
    .textContent({ timeout: 60_000 })
    .catch(() => null);
  const combobox = row.getByRole("combobox");
  const dtype = (await combobox.count()) ? await combobox.inputValue() : DEFAULT_DTYPE;
  const real = await realDownload(EXTERNAL_DATA.task, EXTERNAL_DATA.id, dtypePlan(EXTERNAL_DATA.task, dtype));
  await evidence.screenshot("external-data-row");
  evidence.note("externalData", { id: EXTERNAL_DATA.id, dtype, shown: sizeText, real: mb(real.bytes), files: real.files.map((f) => `${f.file}=${f.size}`) });
  if (!sizeText) {
    problems.push(`${EXTERNAL_DATA.id} (${dtype}) shows no size; its files total ${mb(real.bytes)}`);
  } else {
    const [shown] = sizesIn(sizeText);
    const displayRounding = sizeText.endsWith("GB") ? 0.05 * 1024 ** 3 : 0.5 * 1024 ** 2;
    if (shown.bytes + displayRounding < real.bytes) {
      problems.push(`${EXTERNAL_DATA.id} (${dtype}) shows ${sizeText}, but its files total ${mb(real.bytes)} including external data`);
    }
  }

  const curated = await curatedBrowserModels();
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const cards = page.getByRole("heading", { name: "Test open models without the setup" }).locator("xpath=ancestor::div[1]/following-sibling::div[1]").getByRole("button");
  await cards.first().waitFor();
  const cardTexts = (await cards.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  await evidence.screenshot("landing-cards");
  const cardNotes = {};
  for (const model of curated) {
    const text = cardTexts.find((t) => t.includes(model.name));
    if (!text) continue;
    const real = await realDownload(model.task, model.id, model.plan);
    const sizes = sizesIn(text);
    cardNotes[model.id] = { shown: sizes.map((s) => s.text), real: mb(real.bytes) };
    if (sizes.length === 0) problems.push(`the ${model.name} card shows no size; its files total ${mb(real.bytes)}`);
    for (const s of sizes.filter((s) => !withinTolerance(s.bytes, real.bytes))) {
      problems.push(`the ${model.name} card says "${s.text}", its files total ${mb(real.bytes)}`);
    }
  }
  evidence.note("cards", cardNotes);

  assert.ok(problems.length === 0, problems.join("\n"));
}

function rowIds(page) {
  return modelRows(page).evaluateAll((items) =>
    items.map((item) => {
      const rect = item.getBoundingClientRect();
      return { id: item.querySelector("span")?.textContent?.trim() ?? "", visible: rect.bottom > 0 && rect.top < window.innerHeight };
    })
  );
}

function modelRows(page) {
  return page.getByRole("listitem").filter({ has: page.getByText(HUB_ID) });
}
