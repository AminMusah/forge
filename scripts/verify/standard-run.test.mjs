import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";
import { chatRun, playgroundRun } from "./run-record.mjs";
import { workloadLedger } from "./workloads.mjs";

const { medianRun } = await importApp("lib/benchmark/standard-run.ts");
const { implausible } = await importApp("lib/benchmark/plausible.ts");
const { canBenchmark, estimateMs, workloadFor } = await importApp("lib/benchmark/workloads.ts");
const { defaultModels } = await importApp("lib/models.ts");
const { hfTasks, taskSpec } = await importApp("lib/tasks.ts");

/** Add a line for new work. Never edit one: speeds measured under a tag are ranked against each other. */
const FROZEN = {
  "chat-v1": "47f34fdb3532fca8",
  "playground-v1 audio-classification": "af33d8d0b55ff567",
  "playground-v1 automatic-speech-recognition": "73fa0aa51502397f",
  "playground-v1 background-removal": "4ca75dc7a626563d",
  "playground-v1 document-question-answering": "326032ad276ecc23",
  "playground-v1 image-classification": "4ca75dc7a626563d",
  "playground-v1 image-segmentation": "4ca75dc7a626563d",
  "playground-v1 image-to-image": "4ca75dc7a626563d",
  "playground-v1 image-to-text": "4ca75dc7a626563d",
  "playground-v1 object-detection": "74eea6bdff25e6a3",
  "playground-v1 question-answering": "c0a4b7965d341f8c",
  "playground-v1 summarization": "1c4ab621bd345863",
  "playground-v1 text-classification": "12fad78730497996",
  "playground-v1 text-to-audio": "12fad78730497996",
  "playground-v1 text2text-generation": "12fad78730497996",
  "playground-v1 token-classification": "12fad78730497996",
  "playground-v1 translation": "12fad78730497996",
  "playground-v1 zero-shot-audio-classification": "4f47f3f94e507152",
  "playground-v1 zero-shot-classification": "41fa8617c8d8cf68",
  "playground-v1 zero-shot-image-classification": "c8dd563458b6d265",
  "playground-v1 zero-shot-object-detection": "db4f1c77a14ead05",
};

test("what a workload tag stands for never changes", async () => {
  assert.deepEqual(
    await workloadLedger(),
    FROZEN,
    "A workload's text, files, repeats or pipeline options changed. Records under its tag no longer compare with new ones: put the old work back and give the new work its own tag (chat-v2, playground-v2) in lib/benchmark/workloads.ts and runRecordSchema."
  );
});

test("every task Forge runs has a standard run, except the one whose input differs per model", () => {
  assert.deepEqual(hfTasks.filter((task) => taskSpec(task).surface && !workloadFor(task)), ["fill-mask"]);
  for (const model of defaultModels) assert.equal(canBenchmark(model), model.runtime === "browser", model.id);
});

const reply = (ttftMs, prefillMs, decodeTokensPerSecond) => ({
  load: { source: "memory" },
  device: "webgpu",
  dtype: "q4",
  kind: "generation",
  firstRun: false,
  promptTokens: 540,
  newTokens: 128,
  ttftMs,
  prefillTokensPerSecond: (540 / prefillMs) * 1_000,
  decodeTokensPerSecond,
});

test("the median is taken number by number, and still makes a record the server accepts", () => {
  const runs = [reply(5_000, 4_990, 30), reply(9_000, 4_000, 10), reply(6_000, 5_990, 20)];
  const median = medianRun(runs);
  assert.deepEqual([median.ttftMs, median.prefillTokensPerSecond, median.decodeTokensPerSecond], [6_000, (540 / 4_990) * 1_000, 20]);
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 500; i++) {
    const some = Array.from({ length: 3 }, () => {
      const prefill = 5 + 9_000 * random();
      return reply(prefill + (random() < 0.5 ? 0 : 3_000 * random()), prefill, 0.5 + 200 * random());
    });
    const { load, device, dtype, ...work } = medianRun(some);
    assert.equal(implausible(chatRun({ origin: { kind: "standard", workload: "chat-v1" }, dtype, device, load, work })), null, JSON.stringify(some));
  }
  const inference = [5, 1, 4, 2, 90].map((inferenceMs) => ({ load: { source: "memory" }, device: "webgpu", dtype: "q8", kind: "inference", firstRun: false, inferenceMs }));
  assert.equal(medianRun(inference).inferenceMs, 4);
});

test("a standard record says how it got the model, and never counts a warm-up", () => {
  const origin = { kind: "standard", workload: "playground-v1" };
  const load = { source: "download", ms: 9_000, phases: null };
  assert.equal(implausible(playgroundRun({ origin, load })), null);
  assert.equal(typeof implausible(playgroundRun({ origin, load, work: { firstRun: true } })), "string");
  assert.equal(typeof implausible(playgroundRun({ origin, load, work: { kind: "load" } })), "string");
  assert.equal(typeof implausible(playgroundRun({ load })), "string", "a person's run right after a load is the model's first");
});

test("the time it takes is judged from this device's last run, else from the laptop it was measured on", () => {
  const work = workloadFor("image-segmentation");
  assert.deepEqual(estimateMs(work, { inferenceMs: 1_000 }), { from: "this device", ms: 6_000 });
  assert.equal(estimateMs(work, undefined).from, "a laptop");
  assert.equal(estimateMs(workloadFor("text-generation"), { loadMs: 900 }).from, "a laptop");
});
