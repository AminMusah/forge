import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, openPlayground, runInPlayground } from "../playground.mjs";
import { TRAP_CHAT, TRAP_MODEL, seedTrapStores, stubHubRepo, workingRepoFiles } from "../trap.mjs";
import { endedJob, recordWorker } from "../worker-traffic.mjs";

export const id = "models.load-is-measured";
export const feature = "models";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = [];
export const files = [
  "lib/browser-models/**",
  "lib/playground/bridge.ts",
  "hooks/use-model-perf-store.ts",
  "components/chat/playground-view.tsx",
  "scripts/verify/playground.mjs",
  "scripts/verify/trap.mjs",
  "scripts/verify/worker-traffic.mjs",
  "package.json",
];
export const asserts =
  "A playground run reports whether its model was downloaded, read from the cache or already loaded, how long getting the files and creating the session took, and that it ran on the CPU; every duration fits what the page's clock saw, and the playground shows the same numbers";
export const timeoutMs = 5 * 60_000;

const GRAPH = "onnx/model_quantized.onnx";
const DELAY_MS = 1_500;
const WAIT = { timeout: 120_000 };

export async function run({ page, context, evidence, stub }) {
  await stubHubRepo(stub, TRAP_MODEL.id, workingRepoFiles(), { delayMs: { [GRAPH]: DELAY_MS } });
  const { defaultModels } = await importApp("lib/models.ts");
  await recordWorker(context);
  await seedTrapStores(page, { models: defaultModels });

  const open = () => openPlayground(page, `/c/${TRAP_CHAT.id}?forge-device=wasm`);
  const segment = async (frame, label) => {
    const { error } = await runInPlayground(frame, FIXTURE_INPUTS[TRAP_MODEL.task]());
    assert.equal(error, undefined, `${label}: forge.run rejected: ${error}`);
    const job = await endedJob(page, -1, WAIT);
    const seenMs = job.endedAt - job.sentAt;
    evidence.note(label, { ...job.stats, seenMs });
    assert.equal(job.stats.device, "wasm", `${label}: the model ran on WASM`);
    assert.equal(job.stats.dtype, TRAP_MODEL.dtype, `${label}: dtype`);
    assert.equal(job.stats.firstRun, job.stats.load.source !== "memory", `${label}: firstRun`);
    const { load, inferenceMs } = job.stats;
    assert.ok(inferenceMs > 0, `${label}: no inference time`);
    assert.ok(inferenceMs + (load.ms ?? 0) <= seenMs, `${label}: the run says it took longer than the page waited for it (${seenMs} ms)`);
    return job.stats;
  };
  const splits = ({ load }, label) => {
    assert.ok(load.phases, `${label}: files and session creation were not told apart`);
    assert.ok(Math.abs(load.phases.filesMs + load.phases.sessionMs - load.ms) < 1, `${label}: the phases don't add up to the load`);
  };

  // A fresh browser profile has no ONNX Runtime either.
  let frame = await open();
  const first = await segment(frame, "first download");
  assert.equal(first.load.source, "download");
  assert.ok(first.load.ms >= DELAY_MS, `the graph took ${DELAY_MS} ms to arrive, but the load says ${first.load.ms} ms`);
  assert.equal(first.load.phases, null, "ONNX Runtime was downloaded inside this load, so it can't be split");
  const shown = await page.getByText(/^loaded .* last run /).innerText();
  assert.equal(shown, `loaded ${(first.load.ms / 1000).toFixed(1)}s · last run ${Math.round(first.inferenceMs)}ms`);
  await evidence.screenshot("first-run");

  const again = await segment(frame, "already loaded");
  assert.deepEqual(again.load, { source: "memory" }, "the second run found the model loaded and must not claim a load");
  assert.match(await page.getByText(/^loaded .* last run /).innerText(), new RegExp(`^loaded ${(first.load.ms / 1000).toFixed(1)}s `), "a warm run erased the load time");

  frame = await open();
  const cached = await segment(frame, "from the cache");
  assert.equal(cached.load.source, "cache");
  splits(cached, "from the cache");

  await page.evaluate(async (file) => {
    const cache = await caches.open("transformers-cache");
    for (const request of await cache.keys()) if (request.url.endsWith(file)) await cache.delete(request);
  }, `${TRAP_MODEL.id}/resolve/main/${GRAPH}`);
  frame = await open();
  const second = await segment(frame, "second download");
  assert.equal(second.load.source, "download", "the graph was missing from the cache");
  splits(second, "second download");
  assert.ok(second.load.phases.filesMs >= DELAY_MS, `the graph took ${DELAY_MS} ms to arrive, but the files took ${second.load.phases.filesMs} ms`);
  assert.ok(second.load.phases.sessionMs < DELAY_MS, `session creation (${second.load.phases.sessionMs} ms) includes the download`);
}
