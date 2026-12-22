import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, openPlayground } from "../playground.mjs";
import { TRAP_CHAT, TRAP_MODEL, seedTrapStores, stubHubRepo, trapRepoFiles } from "../trap.mjs";

export const id = "models.load-progress";
export const feature = "models";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = ["61e46500bdad36e046eccec578872727bb8473aa"];
export const files = ["lib/browser-models/**", "lib/deployment/client.ts", "lib/playground/bridge.ts", "scripts/verify/playground.mjs", "scripts/verify/trap.mjs", "package.json"];
export const asserts =
  "While a model downloads, the percentage is the share of all its bytes: near 0 while only the small files have arrived, the graph's share once the graph has, and 100 only when the last file lands; it never goes back";
export const timeoutMs = 5 * 60_000;

const MB = 1024 * 1024;
const GRAPH = "onnx/model_quantized.onnx";
const WEIGHTS = "onnx/model_quantized.onnx_data";
const QUIET_MS = 2_000;

export async function run({ page, evidence, stub }) {
  const repo = { ...trapRepoFiles({ externalData: true, padding: 4 * MB }), [WEIGHTS]: Buffer.alloc(6 * MB) };
  const hub = await stubHubRepo(stub, TRAP_MODEL.id, repo, { hold: [GRAPH, WEIGHTS] });

  const { defaultModels } = await importApp("lib/models.ts");
  await seedTrapStores(page, { models: defaultModels });
  const frame = await openPlayground(page, `/c/${TRAP_CHAT.id}?forge-device=wasm`);
  await frame.evaluate((input) => {
    window.__progress = [];
    window.forge.run(input, (text) => window.__progress.push(text)).catch(() => {});
  }, FIXTURE_INPUTS[TRAP_MODEL.task]());

  const percents = async () =>
    (await frame.evaluate(() => window.__progress)).map((text) => /(\d+)%/.exec(text)?.[1]).filter(Boolean).map(Number);
  const quiet = async (label) => {
    await page.waitForTimeout(QUIET_MS);
    const seen = await percents();
    evidence.note(label, seen.length ? `${Math.min(...seen)}..${seen.at(-1)}% (${seen.length} updates)` : "no percentage yet");
    return seen.at(-1) ?? 0;
  };

  await hub.requested(GRAPH);
  await hub.requested(WEIGHTS);
  const small = await quiet("small files in, 10 MB still to come");
  assert.ok(small <= 1, `the download reads ${small}% while its two big files, 10 of 10 MB, have not started`);

  hub.release(GRAPH);
  await frame.waitForFunction(() => window.__progress.some((text) => /[1-9]\d%/.test(text)), null, { timeout: 30_000 }).catch(() => {});
  const graph = await quiet("4 MB graph in, 6 MB of weights still to come");
  assert.ok(graph >= 35 && graph <= 45, `the download reads ${graph}% with 4 of 10 MB in`);

  hub.release(WEIGHTS);
  await frame.waitForFunction(() => window.__progress.some((text) => text.includes("100%")), null, { timeout: 30_000 }).catch(() => {});
  const all = await quiet("everything in");
  assert.equal(all, 100, `the download reads ${all}% with every file in`);
  const seen = await percents();
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b), "the percentage went backwards");
}
