import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import { importApp } from "./harness.mjs";

/** Stands in for worker.ts: records what it was sent, and answers when the test says so. */
class FakeWorker extends EventTarget {
  static all = [];
  sent = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  postMessage(message) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  answer(message) {
    if (!this.terminated) this.dispatchEvent(new MessageEvent("message", { data: message }));
  }
  jobs(type = "generate") {
    return this.sent.filter((m) => m.type === type);
  }
}
globalThis.Worker = FakeWorker;
globalThis.window = Object.assign(new EventTarget(), { location: { search: "" } });
const { generate, loadSpecFor, subscribeHealth } = await importApp("lib/browser-models/index.ts");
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
  const health = [];
  const unsubscribe = subscribeHealth((report) => health.push(report));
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
  assert.deepEqual(health, [], "a stopped job proves nothing about its model");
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

test("a job whose owner already stopped never reaches the worker", SETTLES, async () => {
  await assert.rejects(generate(spec, [], { signal: AbortSignal.abort(), onToken() {} }), { name: "AbortError" });
  await tick();
  assert.equal(FakeWorker.all.length, 0);
});
