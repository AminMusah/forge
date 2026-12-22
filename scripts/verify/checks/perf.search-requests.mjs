import assert from "node:assert/strict";

import { openModelSearch, stubHubSearch, typeOnClock } from "../hub-search.mjs";

export const id = "perf.search-requests";
export const feature = "perf";
export const layer = "ci";
export const mode = "local";
export const guards = ["1ad7c4bd3e4c928e257dd8cf568fc9c205cd90e3"];
export const files = [
  "app/models/page.tsx",
  "lib/hf-search.ts",
  "lib/lifetime.ts",
  "lib/browser-models/**",
  "scripts/verify/hub-search.mjs",
];
export const asserts = "Typing 8 characters in the /models search sends at most 1 search request, and never re-reads the whole model cache";
export const timeoutMs = 240_000;

const QUERY = "segforme";

export async function run({ page, context, evidence, stub }) {
  await context.addInitScript(() => {
    window.__verifyCacheWalks = 0;
    for (const method of ["keys", "matchAll"]) {
      const original = Cache.prototype[method];
      Cache.prototype[method] = function (...args) {
        if (args.length === 0) window.__verifyCacheWalks++;
        return original.apply(this, args);
      };
    }
  });
  const hub = await stubHubSearch(stub);
  await openModelSearch(page);
  const walksBefore = await page.evaluate(() => window.__verifyCacheWalks);
  hub.reset();
  await typeOnClock(page, QUERY);
  const walks = (await page.evaluate(() => window.__verifyCacheWalks)) - walksBefore;
  await evidence.screenshot("typed");
  evidence.note("searches", hub.searches);
  evidence.note("cacheWalks", { onLoad: walksBefore, typing: walks });

  const problems = [];
  if (hub.searches.length > 1) problems.push(`typing ${QUERY.length} characters sent ${hub.searches.length} searches: ${hub.searches.join(", ")}`);
  if (walks > 0) problems.push(`typing re-read the whole model cache ${walks} time(s)`);
  assert.deepEqual(problems, [], problems.join("\n"));
}
