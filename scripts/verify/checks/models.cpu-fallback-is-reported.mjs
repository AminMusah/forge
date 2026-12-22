import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, openPlayground, runInPlayground } from "../playground.mjs";
import { CHANNEL_CHAT, CHANNEL_MODEL, channelRepoFiles, seedOpenedModel, stubHubRepo, uncache } from "../trap.mjs";
import { endedJob, recordWorker } from "../worker-traffic.mjs";

export const id = "models.cpu-fallback-is-reported";
export const feature = "models";
export const layer = "gpu";
export const mode = "hosted";
export const guards = [];
// Red because of transformers.js 4.2.0: backends/onnx.js chains session creation on one promise, so after a
// failed WebGPU session the WASM retry rejects with the same error without running. Make this gating once it can pass.
export const gating = false;
export const files = ["lib/browser-models/**", "lib/forge-error.ts", "scripts/verify/playground.mjs", "scripts/verify/trap.mjs", "scripts/verify/worker-traffic.mjs", "package.json"];
export const asserts =
  "When WebGPU can't create a playground model's session and Forge retries on the CPU, every run on that model reports that it ran on WASM, and the load reports its whole time without a split";
export const timeoutMs = 5 * 60_000;

const GRAPH = "onnx/model_quantized.onnx";

export async function run({ page, context, evidence, stub }) {
  await stubHubRepo(stub, CHANNEL_MODEL.id, channelRepoFiles());
  // The WebGPU attempt gets a graph no session accepts and the retry a good one. `Vary: *` keeps the first out of Cache Storage.
  let attempts = 0;
  await stub(new RegExp(`${CHANNEL_MODEL.id}/resolve/main/${GRAPH}`), (route) => {
    if (route.request().method() !== "GET" || route.request().headers().range || ++attempts > 1) return route.fallback();
    return route.fulfill({ status: 200, body: "not a graph", headers: { "access-control-allow-origin": "*", "access-control-expose-headers": "vary", vary: "*" } });
  });
  const { defaultModels } = await importApp("lib/models.ts");
  await recordWorker(context);
  await seedOpenedModel(page, CHANNEL_MODEL, { models: defaultModels, chats: [CHANNEL_CHAT] });
  await uncache(page, CHANNEL_MODEL.id);

  const frame = await openPlayground(page, `/c/${CHANNEL_CHAT.id}`);
  for (const label of ["first run", "second run"]) {
    const { error } = await runInPlayground(frame, FIXTURE_INPUTS[CHANNEL_MODEL.task]());
    assert.equal(error, undefined, `${label}: forge.run rejected: ${error}`);
    const { stats, sentAt, endedAt } = await endedJob(page, -1, { timeout: 120_000 });
    evidence.note(label, { ...stats, seenMs: endedAt - sentAt });
    assert.equal(stats.device, "wasm", `${label}: the model ran on the CPU and the stats say ${stats.device}`);
    if (label === "first run") {
      assert.equal(stats.load.source, "download");
      assert.equal(stats.load.phases, null, "a load tried twice can't be split into one download and one session");
      assert.ok(stats.load.ms + stats.inferenceMs <= endedAt - sentAt);
    } else assert.deepEqual(stats.load, { source: "memory" });
  }
  assert.equal(attempts, 2, "the graph was not fetched once per device, so this run proved nothing");
}
