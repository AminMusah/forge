import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick, setTimeout as sleep } from "node:timers/promises";

import { importApp } from "./harness.mjs";

const { createLatestRun } = await importApp("lib/lifetime.ts");

/** A run whose calls settle when the test says so, and everything its handlers heard. */
function harness(options = {}) {
  const calls = [];
  const heard = [];
  const latest = createLatestRun();
  latest.configure(
    (signal, name) => new Promise((resolve, reject) => calls.push({ name, signal, resolve, reject })),
    {
      onResult: (value) => heard.push(["result", value]),
      onError: (error) => heard.push(["error", error.message]),
      onStopped: () => heard.push(["stopped"]),
      ...options,
    }
  );
  return { calls, heard, latest, unmount: latest.mount() };
}

test("a newer run aborts the previous one, whose late result or failure is never heard", async () => {
  const { calls, heard, latest } = harness();
  latest.start("a");
  latest.start("b");
  latest.start("c");
  assert.deepEqual(calls.map((c) => c.signal.aborted), [true, true, false]);
  calls[0].resolve("late");
  calls[1].reject(new Error("late"));
  await tick();
  assert.equal(latest.isRunning(), true);
  calls[2].resolve("c");
  await tick();
  assert.deepEqual(heard, [["result", "c"]]);
  assert.equal(latest.isRunning(), false);
});

test("stop settles at once and drops whatever the run does afterwards", async () => {
  const { calls, heard, latest } = harness();
  latest.stop();
  assert.deepEqual(heard, []);
  latest.start("a");
  latest.stop();
  assert.deepEqual(heard, [["stopped"]]);
  assert.equal(latest.isRunning(), false);
  assert.equal(calls[0].signal.aborted, true);
  calls[0].reject(new Error("aborted"));
  await tick();
  assert.deepEqual(heard, [["stopped"]]);
});

test("an unmount aborts silently, and StrictMode's remount can start again", async () => {
  const { calls, heard, latest, unmount } = harness();
  latest.start("first mount");
  unmount();
  assert.equal(calls[0].signal.aborted, true);
  latest.start("after unmount");
  assert.equal(calls.length, 1);
  latest.mount();
  latest.start("second mount");
  calls[0].reject(new Error("late"));
  calls[1].resolve("ok");
  await tick();
  assert.deepEqual(heard, [["result", "ok"]]);
});

test("a burst of debounced starts runs once, and stopping during the wait runs nothing", async () => {
  const { calls, latest } = harness({ debounceMs: 10 });
  latest.start("a");
  latest.start("b");
  assert.equal(latest.isRunning(), true);
  await sleep(40);
  assert.deepEqual(calls.map((c) => c.name), ["b"]);
  latest.start("c");
  latest.stop();
  await sleep(40);
  assert.equal(calls.length, 1);
});

test("a run that throws before it returns a promise reports through onError", async () => {
  const heard = [];
  const latest = createLatestRun();
  latest.configure(() => { throw new Error("sync"); }, { onError: (e) => heard.push(e.message) });
  latest.start();
  await tick();
  assert.deepEqual(heard, ["sync"]);
});
