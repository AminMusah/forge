import assert from "node:assert/strict";
import { test } from "node:test";

import { env } from "@huggingface/transformers";
import { z } from "zod";

import { FakeWorker } from "./fake-worker.mjs";
import { importApp } from "./harness.mjs";
import { ALLOWED_KEYS, expectedKeys, freeTextIn, keysOf } from "./run-record.mjs";

globalThis.Worker = FakeWorker;

const { DTYPES, generate, loadSpecFor, preload, run, subscribeJobs } = await importApp("lib/browser-models/index.ts");
const { TRANSFORMERS_VERSION } = await importApp("lib/browser-models/spec.ts");
const { runRecord, runRecordSchema } = await importApp("lib/browser-models/run-record.ts");
const { hfTasks } = await importApp("lib/tasks.ts");
const { defaultModels } = await importApp("lib/models.ts");

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const here = { gpu: { vendor: "intel", architecture: "gen-12lp" }, browser: { userAgent: CHROME, maxTouchPoints: 0 }, origin: { kind: "use" } };
const chat = loadSpecFor({ id: "onnx-community/Qwen2.5-0.5B-Instruct", task: "text-generation" });
const segmenter = loadSpecFor({ id: "Xenova/segformer-b0", task: "image-segmentation", dtype: "q8" });
const cached = { source: "cache", ms: 900.5, phases: { filesMs: 400, sessionMs: 500.5 } };
const generation = { kind: "generation", firstRun: true, promptTokens: 40, newTokens: 1, ttftMs: 300, prefillTokensPerSecond: 200, decodeTokensPerSecond: null };
const worked = { spec: chat, isPublic: true, outcome: { result: "worked", stats: { load: cached, device: "webgpu", dtype: "q4", ...generation } } };
const failed = { ...worked, outcome: { result: "failed", phase: "load", code: "out-of-memory" } };

test("a run of a model from a shared link has no record", () => {
  const shared = loadSpecFor({ id: "someone/fruit", task: "text-generation", revision: "a".repeat(40) });
  assert.ok(runRecord(worked, here));
  for (const report of [worked, failed]) assert.equal(runRecord({ ...report, spec: shared }, here), null);
});

test("no field of the record can hold free text, and no key can be added without a name", () => {
  assert.deepEqual(freeTextIn(runRecordSchema), []);
});

test("the guard against free text sees every way to let some in", () => {
  const holes = {
    "a plain string": z.string(),
    "a capped string": z.string().max(20),
    "a pattern without a cap": z.string().regex(/^[a-z]+$/),
    "a pattern that isn't anchored": z.string().max(20).regex(/[a-z]+/),
    "a pattern with spaces": z.string().max(20).regex(/^[a-z ]+$/),
    "an email": z.email().max(100),
    "an identifier": z.uuid().max(36),
    "anything": z.unknown(),
    "a list of strings": z.array(z.string()),
    "free keys": z.record(z.string(), z.number()),
    "an open object": z.looseObject({ ms: z.number() }),
    "an object that strips": z.object({ ms: z.number() }),
    "a union with a string": z.union([z.enum(["q4"]), z.string()]),
    "a string inside an object": z.strictObject({ note: z.string().nullable() }),
  };
  for (const [name, hole] of Object.entries(holes)) {
    assert.notDeepEqual(freeTextIn(runRecordSchema.extend({ extra: hole })), [], `${name} went unnoticed`);
  }
});

test("the schema names exactly the allowed keys", () => {
  const keys = new Set();
  const walk = (node, path) => {
    for (const option of node.anyOf ?? node.oneOf ?? []) walk(option, path);
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      keys.add(`${path}${key}`);
      walk(child, `${path}${key}.`);
    }
  };
  walk(z.toJSONSchema(runRecordSchema), "");
  assert.deepEqual([...keys].sort(), [...ALLOWED_KEYS].sort());
});

test("a run, a failure and a stop each become a whole record; what wasn't measured stays null", () => {
  const record = runRecord(worked, here);
  assert.deepEqual(record, {
    v: 1,
    runtime: "browser",
    transformers: TRANSFORMERS_VERSION,
    modelId: chat.modelId,
    task: "text-generation",
    dtype: "q4",
    device: "webgpu",
    gpu: { vendor: "intel", architecture: "gen-12lp" },
    engine: "blink",
    os: "windows",
    origin: { kind: "use" },
    outcome: { result: "worked", load: cached, work: generation },
  });
  assert.deepEqual(keysOf(record).sort(), expectedKeys(record).toSorted());
  assert.deepEqual(runRecord(failed, here).outcome, failed.outcome);
  assert.deepEqual(runRecord({ ...worked, outcome: { result: "stopped" } }, here).outcome, { result: "stopped" });
  assert.deepEqual(runRecord(worked, { ...here, origin: { kind: "standard", workload: "chat-v1" } }).origin, { kind: "standard", workload: "chat-v1" });
});

test("nothing is recorded for a model not known to be public, or a job that measured nothing", () => {
  for (const report of [worked, failed]) assert.equal(runRecord({ ...report, isPublic: false }, here), null);
  assert.equal(runRecord({ ...worked, outcome: { result: "worked", stats: null } }, here), null);
});

test("an id that isn't a Hub repo's, or a stat nobody declared, is not recorded", () => {
  for (const id of ["my-local-model", "byo:llama3:8b", "../etc/passwd", "a/b/c", "http://localhost:11434/v1", "org/name with spaces", `org/${"x".repeat(97)}`]) {
    assert.equal(runRecord({ ...worked, spec: { ...chat, modelId: id } }, here), null, id);
  }
  assert.equal(runRecord({ ...worked, outcome: { result: "worked", stats: { ...worked.outcome.stats, prompt: "hello" } } }, here), null);
});

test("a GPU name that isn't a normalized identifier is dropped, not recorded", () => {
  const gpuOf = (gpu) => runRecord(worked, { ...here, gpu }).gpu;
  assert.deepEqual(gpuOf({ vendor: "", architecture: "Intel(R) Iris(R) Xe Graphics" }), { vendor: null, architecture: null });
  assert.equal(gpuOf(null), null);
});

test("the browser is recorded as an engine and an OS family", () => {
  const safari = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const cases = [
    [CHROME, 0, "blink", "windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0", 0, "gecko", "linux"],
    ["Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0", 5, "gecko", "android"],
    ["Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36", 5, "blink", "android"],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36", 0, "blink", "chromeos"],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari} Version/26.1 Safari/605.1.15`, 0, "webkit", "macos"],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari} Version/26.1 Safari/605.1.15`, 5, "webkit", "ios"],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) ${safari} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 5, "webkit", "ios"],
    ["curl/8.9.1", 0, "other", "other"],
  ];
  for (const [userAgent, maxTouchPoints, engine, os] of cases) {
    const record = runRecord(worked, { ...here, browser: { userAgent, maxTouchPoints } });
    assert.deepEqual([record.engine, record.os], [engine, os], userAgent);
  }
});

test("every quantization Forge loads, every curated browser model and the installed library fit the schema", () => {
  for (const task of hfTasks) {
    for (const dtype of DTYPES) {
      const spec = loadSpecFor({ id: "org/model", task, dtype });
      assert.deepEqual(runRecord({ ...failed, spec }, here)?.dtype, spec.dtype, `${task} ${dtype}`);
    }
  }
  for (const model of defaultModels.filter((m) => m.runtime === "browser")) {
    assert.ok(runRecord({ ...failed, spec: loadSpecFor(model) }, here), model.id);
  }
  assert.equal(TRANSFORMERS_VERSION, env.version);
});

test("what a person types, attaches and gets back never reaches the record of the job", async () => {
  const MARKER = "zebra-quartz-7f3a";
  const reports = [];
  const unsubscribe = subscribeJobs((report) => reports.push(report));
  const signal = new AbortController().signal;
  const answer = (reply) => {
    const worker = FakeWorker.all.at(-1);
    const { id } = worker.sent.at(-1);
    for (const message of reply) worker.answer({ id, ...message });
  };
  const { stats } = worked.outcome;

  const replied = generate(chat, [{ role: "user", content: `<file name="${MARKER}.txt">${MARKER}</file> ${MARKER}` }], { signal, onToken() {} });
  answer([{ type: "served" }, { type: "token", delta: MARKER }, { type: "stats", stats }, { type: "done" }]);
  await replied;

  const segmented = run(segmenter, { text: MARKER, labels: [MARKER], options: { [MARKER]: MARKER } }, { signal });
  answer([{ type: "served" }, { type: "stats", stats: { load: { source: "memory" }, device: "webgpu", dtype: "q8", kind: "inference", firstRun: false, inferenceMs: 12 } }, { type: "result", data: [{ label: MARKER }] }]);
  await segmented;

  const broke = run(segmenter, { text: MARKER }, { signal });
  answer([{ type: "error", code: "unknown", phase: "run", detail: `Bad input: ${MARKER}` }]);
  await assert.rejects(broke, { message: `Bad input: ${MARKER}` });

  const typed = preload(loadSpecFor({ id: `${MARKER}/private`, task: "text-generation" }), { signal });
  answer([{ type: "error", code: "unknown", phase: "load", detail: `Unauthorized access to file: "https://huggingface.co/${MARKER}/private"` }]);
  await assert.rejects(typed);
  unsubscribe();

  const records = reports.map((report) => runRecord(report, here));
  assert.deepEqual(records.map((r) => r?.outcome.result ?? null), ["worked", "worked", "failed", null], "the last model never proved public");
  for (const record of records.filter(Boolean)) {
    assert.ok(!JSON.stringify(record).includes(MARKER), JSON.stringify(record));
    assert.deepEqual(keysOf(record).sort(), expectedKeys(record).toSorted());
  }
});
