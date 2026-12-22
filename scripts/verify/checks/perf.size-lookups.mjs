import assert from "node:assert/strict";

import { openModelSearch, stubHubSearch, typeOnClock } from "../hub-search.mjs";

export const id = "perf.size-lookups";
export const feature = "perf";
export const layer = "ci";
export const mode = "local";
export const guards = ["1ad7c4bd3e4c928e257dd8cf568fc9c205cd90e3"];
export const files = [
  "app/models/page.tsx",
  "components/models/**",
  "lib/hf-search.ts",
  "lib/lifetime.ts",
  "lib/browser-models/**",
  "scripts/verify/hub-search.mjs",
];
export const asserts = "After typing 8 characters in the /models search, download sizes are looked up for no more models than there are rows on screen";
export const timeoutMs = 240_000;

const QUERY = "segforme";

export async function run({ page, evidence, stub }) {
  const hub = await stubHubSearch(stub);
  // Short enough that most of the 20 results start off screen.
  await page.setViewportSize({ width: 1280, height: 480 });
  await openModelSearch(page);
  hub.reset();
  const rows = await typeOnClock(page, QUERY);
  const listed = await rows.evaluateAll((items) =>
    items.map((item) => {
      const { top, bottom } = item.getBoundingClientRect();
      return bottom > 0 && top < window.innerHeight;
    })
  );
  const visible = listed.filter(Boolean).length;
  const lookedUp = [...new Set(hub.files.map(({ model }) => model))];
  await evidence.screenshot("typed");
  evidence.note("rows", { listed: listed.length, visible });
  evidence.note("modelsLookedUp", lookedUp);
  evidence.note("fileRequests", hub.files.length);

  if (listed.length <= visible) throw new Error(`all ${listed.length} rows are on screen, so a lookup per result would go unnoticed`);
  if (lookedUp.length === 0) throw new Error("no size was looked up at all, so the budget proves nothing");
  assert.ok(lookedUp.length <= visible, `sizes were looked up for ${lookedUp.length} models with ${visible} rows on screen`);
}
