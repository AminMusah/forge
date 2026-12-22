import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import { FakeWorker } from "./fake-worker.mjs";
import { importApp } from "./harness.mjs";

globalThis.Worker = FakeWorker;
globalThis.window = Object.assign(new EventTarget(), { location: { search: "" } });

const { generate, loadSpecFor, run, subscribeJobs } = await importApp("lib/browser-models/index.ts");
// A caller that never settles is the bug here, so it must fail rather than hang.
const SETTLES = { timeout: 5_000 };
const spec = loadSpecFor({ id: "x/chat", task: "text-generation" });

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  FakeWorker.all = [];
});

function reply() {
  const owner = new AbortController();
  const heard = [];
  const job = generate(spec, [{ role: "user", content: "hi" }], {
    signal: owner.signal,
    onProgress: (text) => heard.push(text),
    onToken: (delta) => heard.push(delta),
    onStats: () => heard.push("stats"),
  }).then(() => "resolved", (error) => error.name);
  const worker = FakeWorker.all.at(-1);
  return { owner, heard, job, worker, id: worker.jobs().at(-1).id };
}

const stats = { load: { source: "memory" }, device: "webgpu", dtype: "q4", kind: "inference", firstRun: false, inferenceMs: 1 };

test("stop during a load settles the caller at once, tells the worker, and drops its late messages", SETTLES, async () => {
  const results = [];
  const unsubscribe = subscribeJobs(({ outcome }) => results.push(outcome));
  const { owner, heard, job, worker, id } = reply();
  worker.answer({ type: "progress", id, text: "Loading model…" });
  owner.abort();
  assert.equal(await job, "AbortError");
  assert.deepEqual(worker.jobs("interrupt"), [{ type: "interrupt", id }]);
  worker.answer({ type: "progress", id, text: "Downloading weights… 50%" });
  worker.answer({ type: "token", id, delta: "late" });
  worker.answer({ type: "stats", id, stats });
  worker.answer({ type: "done", id });
  unsubscribe();
  assert.deepEqual(heard, ["Loading model…"]);
  assert.deepEqual(results, [{ result: "stopped" }], "a stopped job proves nothing about its model");
});

test("a message sent while the stopped load is still finishing gets its own reply", SETTLES, async () => {
  const stopped = reply();
  stopped.owner.abort();
  const next = reply();
  assert.equal(next.worker, stopped.worker);
  next.worker.answer({ type: "done", id: stopped.id });
  next.worker.answer({ type: "token", id: next.id, delta: "hello" });
  next.worker.answer({ type: "done", id: next.id });
  assert.equal(await next.job, "resolved");
  assert.deepEqual(next.heard, ["hello"]);
  assert.deepEqual(stopped.heard, []);
});

test("a stopped load that then fails still gets the worker replaced, and only live jobs move to the new one", SETTLES, async () => {
  const stopped = reply();
  stopped.owner.abort();
  const next = reply();
  stopped.worker.answer({ type: "error", id: stopped.id, code: "out-of-memory", phase: "load", detail: "oom" });
  assert.equal(stopped.worker.terminated, true);
  const fresh = FakeWorker.all.at(-1);
  assert.notEqual(fresh, stopped.worker);
  assert.deepEqual(fresh.jobs().map((m) => m.id), [next.id]);
  fresh.answer({ type: "done", id: next.id });
  assert.equal(await next.job, "resolved");
});

test("a failed run gets the worker replaced once and the jobs behind it still run; a failure the model survives keeps it warm", SETTLES, async () => {
  const [failed, next, last] = [reply(), reply(), reply()];
  failed.worker.answer({ type: "error", id: failed.id, code: "unknown", phase: "run", detail: "failed to call OrtRun().", reusable: false });
  assert.equal(await failed.job, "ForgeError");
  assert.equal(failed.worker.terminated, true);
  const fresh = FakeWorker.all.at(-1);
  assert.deepEqual(fresh.jobs().map((m) => m.id), [next.id, last.id], "the failed job must not run again, and the others keep their order");

  fresh.answer({ type: "error", id: next.id, code: "output-contract", phase: "run", detail: "expected an array", reusable: true });
  assert.equal(await next.job, "ForgeError");
  assert.equal(fresh.terminated, false);
  fresh.answer({ type: "done", id: last.id });
  assert.equal(await last.job, "resolved");
  assert.equal(FakeWorker.all.length, 2);
});

let segmenters = 0;

/** A playground run on a model no other test used: what WebGPU refused is remembered for the tab. */
function segment(model = `x/segmenter-${segmenters++}`) {
  const owner = new AbortController();
  const heard = [];
  const spec = loadSpecFor({ id: model, task: "image-segmentation" });
  const job = run(spec, { image: "data:," }, { signal: owner.signal, onStats: (s) => heard.push(s) }).then(
    (data) => data,
    (error) => (error.name === "ForgeError" ? error.code : error.name)
  );
  const worker = FakeWorker.all.at(-1);
  return { owner, heard, job, worker, model, id: worker.jobs("run").at(-1).id };
}
const failedLoad = { startedAt: 1000, source: "download" };
const refusal = (id) => ({ type: "error", id, code: "bad-export", phase: "load", detail: "Can't create a session.", failedLoad });
const devices = (worker) => worker.sent.map((m) => [m.id, m.spec.device]);

test("a model WebGPU refuses finishes on the CPU in a fresh worker, ahead of the jobs queued behind it", SETTLES, async () => {
  const reports = [];
  const unsubscribe = subscribeJobs(({ spec, outcome }) => reports.push([spec.modelId, spec.device, outcome.result]));
  const refused = segment();
  const same = segment(refused.model);
  const other = segment();
  assert.deepEqual(devices(refused.worker), [[refused.id, "webgpu"], [same.id, "webgpu"], [other.id, "webgpu"]]);

  refused.worker.answer(refusal(refused.id));
  assert.equal(refused.worker.terminated, true);
  const fresh = FakeWorker.all.at(-1);
  assert.deepEqual(devices(fresh), [[refused.id, "wasm"], [same.id, "wasm"], [other.id, "webgpu"]]);
  assert.deepEqual(fresh.sent[0].earlier, failedLoad, "the retry can't count the time already spent");
  assert.equal(fresh.sent[1].earlier, undefined);

  for (const { id } of [refused, same, other]) {
    fresh.answer({ type: "stats", id, stats: { ...stats, device: "wasm" } });
    fresh.answer({ type: "result", id, data: id });
  }
  for (const { id, job, heard } of [refused, same, other]) {
    assert.equal(await job, id);
    assert.equal(heard.length, 1);
  }
  unsubscribe();
  assert.deepEqual(
    reports,
    [[refused.model, "wasm", "worked"], [same.model, "wasm", "worked"], [other.model, "webgpu", "worked"]],
    "the refusal is not a broken model"
  );

  const later = segment(refused.model);
  assert.deepEqual(devices(later.worker).at(-1), [later.id, "wasm"], "a later run fails on WebGPU all over again");
  assert.equal(later.worker, fresh);
  later.owner.abort();
  await later.job;
});

test("a model that fails on the CPU too fails once, and the jobs behind it still run", SETTLES, async () => {
  const results = [];
  const unsubscribe = subscribeJobs(({ outcome }) => results.push(outcome));
  const broken = segment();
  const next = segment();
  broken.worker.answer(refusal(broken.id));
  const retry = FakeWorker.all.at(-1);
  retry.answer(refusal(broken.id));
  unsubscribe();
  assert.equal(await broken.job, "bad-export");
  assert.deepEqual(results, [{ result: "failed", phase: "load", code: "bad-export" }]);
  assert.equal(FakeWorker.all.length, 3);
  assert.equal(retry.terminated, true);
  const last = FakeWorker.all.at(-1);
  assert.deepEqual(devices(last), [[next.id, "webgpu"]]);
  last.answer({ type: "result", id: next.id, data: "ran" });
  assert.equal(await next.job, "ran");
});

test("stop during the CPU retry settles at once; a job stopped before its refusal is not retried", SETTLES, async () => {
  const retried = segment();
  retried.worker.answer(refusal(retried.id));
  const fresh = FakeWorker.all.at(-1);
  retried.owner.abort();
  assert.equal(await retried.job, "AbortError");
  assert.deepEqual(fresh.jobs("interrupt").map((m) => m.id), [retried.id]);

  const results = [];
  const unsubscribe = subscribeJobs(({ outcome }) => results.push(outcome));
  const stopped = segment();
  const next = segment();
  stopped.owner.abort();
  assert.equal(await stopped.job, "AbortError");
  stopped.worker.answer(refusal(stopped.id));
  unsubscribe();
  assert.deepEqual(devices(FakeWorker.all.at(-1)), [[next.id, "webgpu"]]);
  assert.deepEqual(results, [{ result: "stopped" }], "the CPU never got to try the model, so it isn't broken");
  next.owner.abort();
  await next.job;
});

test("a chat model WebGPU refuses fails rather than crawl on the CPU", SETTLES, async () => {
  const { job, worker, id } = reply();
  worker.answer(refusal(id));
  assert.equal(await job, "ForgeError");
  assert.equal(FakeWorker.all.length, 1);
});

test("a job whose owner already stopped never reaches the worker", SETTLES, async () => {
  await assert.rejects(generate(spec, [], { signal: AbortSignal.abort(), onToken() {} }), { name: "AbortError" });
  await tick();
  assert.equal(FakeWorker.all.length, 0);
});
