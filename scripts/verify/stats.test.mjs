import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { generationMeter, loadMeter } = await importApp("lib/browser-models/stats.ts");

/** A clock the test sets. */
function clock() {
  const now = () => now.ms;
  now.ms = 1000;
  return now;
}

/** Feeds a meter a 200-id prompt tokenized at 1010, then one new id at each of `times`. */
function generation(times) {
  const now = clock();
  const meter = generationMeter(now);
  now.ms = 1010;
  meter.put([Array(200).fill(1n)]);
  for (const ms of times) {
    now.ms = ms;
    meter.put([[2n]]);
  }
  now.ms = 9999;
  return meter.stats();
}

test("a reply's rates come from its ids: prefill to the first, decode from the first to the last", () => {
  assert.deepEqual(generation([1410, 1510, 1610, 1810]), {
    kind: "generation",
    promptTokens: 200,
    newTokens: 4,
    ttftMs: 410,
    prefillTokensPerSecond: 500,
    decodeTokensPerSecond: 7.5,
  });
});

test("a prompt read in pieces counts from its first piece, not from when the streamer hears of it", () => {
  const now = clock();
  const meter = generationMeter(now);
  now.ms = 1010;
  meter.promptReady(200);
  now.ms = 1300;
  meter.put([Array(200).fill(1n)]);
  now.ms = 1410;
  meter.put([[2n]]);
  const { promptTokens, newTokens, ttftMs, prefillTokensPerSecond } = meter.stats();
  assert.deepEqual([promptTokens, newTokens, ttftMs, prefillTokensPerSecond], [200, 1, 410, 500]);
});

test("a one-token reply has no decode rate, rather than a rate of 0", () => {
  const stats = generation([1410]);
  assert.equal(stats.newTokens, 1);
  assert.equal(stats.decodeTokensPerSecond, null);
});

test("ids that arrive within one tick of a coarse clock give no rate, rather than an infinite one", () => {
  const stats = generation([1010, 1010]);
  assert.equal(stats.prefillTokensPerSecond, null);
  assert.equal(stats.decodeTokensPerSecond, null);
});

test("a run that produced no ids measured nothing", () => {
  assert.equal(generation([]), null);
});

function load(steps, earlier) {
  const now = clock();
  const meter = loadMeter(earlier, now);
  steps(meter, (ms) => (now.ms = ms));
  now.ms = 4000;
  return meter.stats();
}

test("a load splits where the last file is in memory", () => {
  const cached = load((meter, at) => {
    at(1200);
    meter.fileReady();
    at(1500);
    meter.fileReady();
  });
  assert.deepEqual(cached, { source: "cache", ms: 3000, phases: { filesMs: 500, sessionMs: 2500 } });
});

test("one file from the network makes the load a download", () => {
  const stats = load((meter, at) => {
    meter.fileReady();
    meter.fetched("model");
    at(3000);
    meter.fileReady();
  });
  assert.deepEqual(stats, { source: "download", ms: 3000, phases: { filesMs: 2000, sessionMs: 1000 } });
});

test("a load that also downloaded ONNX Runtime reports its total and no split", () => {
  const runtime = load((meter) => {
    meter.fileReady();
    meter.fetched("runtime");
  });
  assert.deepEqual(runtime, { source: "cache", ms: 3000, phases: null });
});

test("a load retried after WebGPU refused it counts from the first attempt and keeps its download, with no split", () => {
  const now = clock();
  const refused = loadMeter(undefined, now);
  refused.fetched("model");
  now.ms = 1600;
  assert.deepEqual(refused.failed(), { startedAt: 1000, source: "download" });
  const retried = load((meter) => meter.fileReady(), { startedAt: 400, source: "download" });
  assert.deepEqual(retried, { source: "download", ms: 3600, phases: null });
});

test("the GPU is named by vendor and architecture only, and asked for as ONNX Runtime asks", async () => {
  const asked = [];
  const info = { vendor: "intel", architecture: "gen-12lp", device: "0x9a49", description: "Intel(R) Iris(R) Xe Graphics" };
  Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async (options) => (asked.push(options), { info }) }, configurable: true });
  const { webgpuAdapter } = await importApp("lib/browser-models/webgpu.ts");
  assert.deepEqual(await webgpuAdapter(), { vendor: "intel", architecture: "gen-12lp" });
  assert.deepEqual(asked, [{ powerPreference: "high-performance" }]);
});
