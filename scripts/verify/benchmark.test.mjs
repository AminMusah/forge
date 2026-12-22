import assert from "node:assert/strict";
import { test } from "node:test";

import { SECRET, convexInMemory } from "./benchmark-server.mjs";
import { importApp } from "./harness.mjs";
import { chatRun, playgroundRun } from "./run-record.mjs";

const { runRecordSchema } = await importApp("lib/browser-models/run-record.ts");
const { implausible } = await importApp("lib/benchmark/plausible.ts");
const { FAILURE_CODES } = await importApp("lib/forge-error.ts");
const { tallyOf, mergeTallies, medianOf, countOf } = await importApp("convex/summary.ts");
const { api } = await importApp("convex/_generated/api.ts");

const failed = (phase, code = "unknown") => ({ outcome: { result: "failed", phase, code } });
const standard = (workload) => ({ origin: { kind: "standard", workload } });
const near = (actual, expected) => assert.ok(Math.abs(actual / expected - 1) <= 0.02, `${actual} is not within 2% of ${expected}`);

test("records a browser can produce are plausible", () => {
  const cached = { source: "cache", ms: 900.5, phases: { filesMs: 400.2, sessionMs: 500.3 } };
  const real = {
    "a chat reply": chatRun(),
    "a one-token reply": chatRun({ work: { newTokens: 1, decodeTokensPerSecond: null } }),
    "a standard chat run": chatRun({ ...standard("chat-v1"), work: { newTokens: 128 } }),
    "a cold first reply": chatRun({ load: cached, work: { firstRun: true, ttftMs: 10_200 } }),
    "a phone on the CPU": playgroundRun({ device: "wasm", gpu: null, engine: "webkit", os: "ios", work: { inferenceMs: 95_000 } }),
    "a slow download": playgroundRun({ load: { source: "download", ms: 4 * 3600_000, phases: null }, work: { firstRun: true } }),
    "a fast GPU": chatRun({ work: { decodeTokensPerSecond: 420, prefillTokensPerSecond: 24_000 } }),
    "a load on its own": chatRun({ load: cached, work: { kind: "load" } }),
    "a failed load without WebGPU": chatRun({ gpu: null, ...failed("load", "no-webgpu") }),
    "a stopped run": chatRun({ outcome: { result: "stopped" } }),
    "speech with one dtype per graph": playgroundRun({ task: "automatic-speech-recognition", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } }),
  };
  for (const [name, record] of Object.entries(real)) {
    assert.ok(runRecordSchema.safeParse(record).success, `${name} doesn't fit the schema`);
    assert.equal(implausible(record), null, name);
  }
});

test("a record no browser can produce is refused, whatever the schema says", () => {
  const load = (load) => ({ load, work: { firstRun: true } });
  const madeUp = {
    "an instant answer": playgroundRun({ work: { inferenceMs: 0 } }),
    "an answer after two hours": playgroundRun({ work: { inferenceMs: 7_200_000 } }),
    "10,000 tokens per second": chatRun({ work: { decodeTokensPerSecond: 10_000 } }),
    "a prefill of a million tokens per second": chatRun({ work: { prefillTokensPerSecond: 1_000_000 } }),
    "a decode speed for one token": chatRun({ work: { newTokens: 1 } }),
    "a prefill longer than the first token took": chatRun({ work: { promptTokens: 1000, prefillTokensPerSecond: 100, ttftMs: 300 } }),
    "a reply that took a day": chatRun({ work: { newTokens: 4000, decodeTokensPerSecond: 0.05 } }),
    "a prompt longer than any context": chatRun({ work: { promptTokens: 10_000_000, prefillTokensPerSecond: null } }),
    "a day-long load": playgroundRun(load({ source: "download", ms: 86_400_000, phases: null })),
    "a two-hour load from the cache": playgroundRun(load({ source: "cache", ms: 7_200_000, phases: null })),
    "load parts that don't add up": playgroundRun(load({ source: "cache", ms: 900, phases: { filesMs: 400, sessionMs: 400 } })),
    "a second run right after a load": playgroundRun({ load: { source: "cache", ms: 900, phases: null }, work: { firstRun: false } }),
    "a standard reply of 127 tokens": chatRun({ ...standard("chat-v1"), work: { newTokens: 127 } }),
    "a standard reply to a short prompt": chatRun({ ...standard("chat-v1"), work: { newTokens: 128, promptTokens: 12 } }),
    "a standard reply without a speed": chatRun({ ...standard("chat-v1"), work: { newTokens: 128, decodeTokensPerSecond: null } }),
    "the chat workload on a segmenter": playgroundRun(standard("chat-v1")),
    "the playground workload on a chat model": chatRun(standard("playground-v1")),
    "an inference time for a chat model": chatRun({ work: { kind: "inference", firstRun: false, inferenceMs: 20 } }),
    "a task Forge can't run": playgroundRun({ task: "depth-estimation" }),
    "a dtype per graph for one graph": chatRun({ dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } }),
    "speech at one dtype": playgroundRun({ task: "automatic-speech-recognition", dtype: "q4" }),
    "a newer library than Forge runs": chatRun({ transformers: "99.0.0" }),
    "WebGPU without an adapter": chatRun({ gpu: null }),
    "Chrome's engine on iOS": chatRun({ os: "ios" }),
    "a browser job failing like a route": chatRun(failed("run", "needs-token")),
    "a bad output before the run": playgroundRun(failed("load", "output-contract")),
  };
  for (const [name, record] of Object.entries(madeUp)) {
    assert.ok(runRecordSchema.safeParse(record).success, `${name} never reaches the check: the schema refuses it`);
    assert.equal(typeof implausible(record), "string", name);
  }
});

test("a model's own failures are plausible, a route's are not", () => {
  const accepted = FAILURE_CODES.filter((code) => implausible(chatRun(failed("run", code))) === null);
  assert.deepEqual(accepted, ["no-webgpu", "gpu-withheld", "gpu-lost", "gpu-limits", "no-architecture", "bad-export", "out-of-memory", "runtime-trap", "output-contract", "download-failed", "unreadable-image", "no-speech", "unknown"]);
});

test("only a failure that is the model's own counts against it", () => {
  const counted = FAILURE_CODES.filter((code) => tallyOf(chatRun(failed("load", code))).loadFailures > 0);
  assert.deepEqual(counted, ["gpu-lost", "gpu-limits", "no-architecture", "bad-export", "out-of-memory", "runtime-trap", "output-contract", "unknown"]);
  for (const code of ["no-webgpu", "gpu-withheld", "download-failed", "unreadable-image", "no-speech"]) {
    assert.deepEqual(tallyOf(chatRun(failed("run", code))), tallyOf(chatRun({ outcome: { result: "stopped" } })), `${code} still adds something`);
  }
});

test("a median is within 2% of the true one, in any order and however the runs are split", () => {
  // A fixed generator, so a failure repeats.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (const size of [1, 2, 5, 6, 101, 1000]) {
    const values = Array.from({ length: size }, () => 0.01 * 200_000 ** random());
    const tallies = values.map((decodeTokensPerSecond) => tallyOf(chatRun({ work: { decodeTokensPerSecond } })));
    const total = tallies.reduce(mergeTallies);
    const sorted = values.toSorted((a, b) => a - b);
    near(medianOf(total.speed), (sorted[Math.floor((size - 1) / 2)] + sorted[Math.floor(size / 2)]) / 2);
    assert.equal(countOf(total.speed), size);
    assert.deepEqual(tallies.toReversed().reduce(mergeTallies), total, "the order changed the result");
    const cut = Math.ceil(size / 3);
    if (cut < size) {
      assert.deepEqual(mergeTallies(tallies.slice(0, cut).reduce(mergeTallies), tallies.slice(cut).reduce(mergeTallies)), total, "the split changed the result");
    }
  }
  assert.equal(medianOf([]), null);
});

test("each kind of record adds what it says about the model, and nothing else", () => {
  const counts = (record) => {
    const { loads, loadFailures, runs, runFailures, speed, ttftMs } = tallyOf(record);
    return [loads, loadFailures, runs, runFailures, countOf(speed), countOf(ttftMs)];
  };
  const cached = { source: "cache", ms: 900, phases: null };
  assert.deepEqual(counts(playgroundRun()), [0, 0, 1, 0, 1, 0], "a warm run is no load");
  assert.deepEqual(counts(playgroundRun({ load: cached, work: { firstRun: true } })), [1, 0, 1, 0, 0, 0], "a first run has no typical speed");
  assert.deepEqual(counts(playgroundRun({ load: cached, work: { kind: "load" } })), [1, 0, 0, 0, 0, 0]);
  assert.deepEqual(counts(playgroundRun(failed("load"))), [1, 1, 0, 0, 0, 0]);
  assert.deepEqual(counts(playgroundRun(failed("run"))), [0, 0, 1, 1, 0, 0]);
  assert.deepEqual(counts(playgroundRun({ outcome: { result: "stopped" } })), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(counts(chatRun()), [0, 0, 1, 0, 1, 0], "a real prompt has any length, so its first token isn't comparable");
  assert.deepEqual(counts(chatRun({ ...standard("chat-v1"), work: { newTokens: 128 } })), [0, 0, 1, 0, 1, 1]);
});

const store = async () => (await convexInMemory()).t;
const write = (t, record) => t.mutation(api.runs.add, { secret: SECRET, record });
const everything = (t) => t.run(async (ctx) => ({ runs: await ctx.db.query("runs").collect(), summaries: await ctx.db.query("summaries").collect() }));
const INTEL = { vendor: "intel", architecture: "gen-12lp" };
const board = (t, filters = {}) => t.query(api.leaderboard.forGroup, { task: "image-segmentation", gpu: INTEL, ...filters });

test("Convex stores nothing without the secret", async () => {
  const t = await store();
  await assert.rejects(t.mutation(api.runs.add, { secret: "guess", record: chatRun() }), { data: "forbidden" });
  await assert.rejects(t.mutation(api.runs.add, { record: chatRun() }));
  delete process.env.BENCHMARK_WRITE_SECRET;
  try {
    await assert.rejects(t.mutation(api.runs.add, { secret: "", record: chatRun() }), { data: "forbidden" }, "an unset secret must not match an empty one");
  } finally {
    process.env.BENCHMARK_WRITE_SECRET = SECRET;
  }
  assert.deepEqual(await everything(t), { runs: [], summaries: [] });
});

test("a stored run is the record and its day; a stopped one leaves no summary", async () => {
  const t = await store();
  const stopped = playgroundRun({ outcome: { result: "stopped" } });
  await write(t, stopped);
  const { runs, summaries } = await everything(t);
  assert.deepEqual(Object.keys(runs[0]).sort(), ["_creationTime", "_id", "day", "record"]);
  assert.match(runs[0].day, /^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(runs[0].record, stopped);
  assert.deepEqual(summaries, []);
});

test("runs add up per model, quantization, device, GPU group, browser, OS, library and workload", async () => {
  const t = await store();
  const apart = [
    {},
    { modelId: "Xenova/other" },
    { dtype: "fp16" },
    { device: "wasm" },
    { gpu: { vendor: "apple", architecture: "metal-3" } },
    { gpu: { vendor: "intel", architecture: null } },
    { engine: "gecko" },
    { os: "linux" },
    { transformers: "4.1.0" },
    standard("playground-v1"),
  ];
  for (const fields of [...apart, ...apart]) await write(t, playgroundRun(fields));
  const { runs, summaries } = await everything(t);
  assert.equal(runs.length, 2 * apart.length);
  assert.equal(summaries.length, apart.length);
  for (const { runs, volume } of summaries) assert.deepEqual([runs, volume], [2, 2]);
});

test("the leaderboard adds browsers and systems up, and keeps CPU runs, real use and standard runs apart", async () => {
  const t = await store();
  for (const inferenceMs of [20, 21, 22]) await write(t, playgroundRun({ ...standard("playground-v1"), work: { inferenceMs } }));
  for (const inferenceMs of [30, 31]) await write(t, playgroundRun({ ...standard("playground-v1"), engine: "gecko", work: { inferenceMs } }));
  for (let i = 0; i < 5; i++) await write(t, playgroundRun({ work: { inferenceMs: 100 } }));
  await write(t, playgroundRun({ device: "wasm", work: { inferenceMs: 5000 } }));

  const { complete, models } = await board(t);
  assert.equal(complete, true);
  assert.deepEqual(models.map((m) => m.device).sort(), ["wasm", "webgpu"]);
  const gpu = models.find((m) => m.device === "webgpu");
  assert.deepEqual(gpu.standard.map(({ workload, runs }) => [workload, runs]), [["playground-v1", 5]]);
  near(gpu.standard[0].speed, 22);
  assert.equal(gpu.typical.runs, 5);
  assert.ok(gpu.typical.tries >= gpu.typical.runs);
  near(gpu.typical.speed, 100);

  const [firefox] = (await board(t, { engine: "gecko" })).models;
  assert.equal(firefox.standard[0].runs, 2);
  near(firefox.standard[0].speed, 30.5);
  assert.deepEqual((await board(t, { gpu: null })).models, []);
});

test("the public reads counts and benchmark speeds at once, and typical speeds and failures only once enough runs back them", async () => {
  const t = await store();
  const read = async () => (await board(t)).models[0];
  await write(t, playgroundRun({ ...standard("playground-v1"), work: { inferenceMs: 40 } }));
  assert.equal((await read()).standard[0].runs, 1);
  near((await read()).standard[0].speed, 40);
  for (let i = 0; i < 4; i++) await write(t, playgroundRun());
  assert.deepEqual((await read()).typical, { tries: 4, runs: 4, speed: null });
  await write(t, playgroundRun());
  assert.equal(typeof (await read()).typical.speed, "number");

  for (let i = 0; i < 19; i++) await write(t, playgroundRun(i % 4 ? { load: { source: "cache", ms: 900, phases: null }, work: { firstRun: true } } : failed("load")));
  assert.deepEqual([(await read()).loads, (await read()).loadFailures], [19, null]);
  await write(t, playgroundRun(failed("load")));
  assert.deepEqual([(await read()).loads, (await read()).loadFailures], [20, 6]);
});

test("nothing the public can call returns a raw record or the time it arrived", async () => {
  const t = await store();
  for (let i = 0; i < 25; i++) await write(t, playgroundRun());
  const answer = JSON.stringify(await board(t));
  for (const key of ["_creationTime", "_id", "day", "record", "engine", "os", "bucket"]) assert.ok(!answer.includes(`"${key}"`), key);

  const { modules } = await convexInMemory();
  const exported = await Promise.all(Object.keys(modules).filter((file) => !file.includes("_generated")).map(async (file) => Object.entries(await modules[file]())));
  const callable = exported.flat().filter(([, value]) => value?.isPublic).map(([name]) => name);
  assert.deepEqual(callable.sort(), ["add", "forGroup", "groups"], "a new public function needs its own look at what it returns");
});

test("the GPU groups of a task are listed once each, however many runs they have, and never more than 200", async () => {
  const t = await store();
  const groupsOf = (task) => t.query(api.leaderboard.groups, { task });
  assert.deepEqual(await groupsOf("image-segmentation"), { complete: true, groups: [] });
  const apple = { vendor: "apple", architecture: "metal-3" };
  const unnamed = { vendor: null, architecture: null };
  for (const gpu of [INTEL, apple, unnamed]) for (const modelId of ["org/a", "org/b"]) for (let i = 0; i < 2; i++) await write(t, playgroundRun({ gpu, modelId }));
  await write(t, playgroundRun({ gpu: null, device: "wasm" }));
  await write(t, chatRun({ gpu: { vendor: "amd", architecture: "rdna-3" } }));
  assert.deepEqual(await groupsOf("image-segmentation"), { complete: true, groups: [unnamed, apple, INTEL, null] });
  assert.deepEqual((await groupsOf("text-generation")).groups, [{ vendor: "amd", architecture: "rdna-3" }]);

  await t.run(async (ctx) => {
    const { _id, _creationTime, ...summary } = await ctx.db.query("summaries").first();
    for (let i = 0; i < 205; i++) await ctx.db.insert("summaries", { ...summary, key: `${i}`, task: "translation", gpuGroup: `v${i}/a` });
  });
  const crowded = await groupsOf("translation");
  assert.deepEqual([crowded.complete, crowded.groups.length], [false, 200]);
});

test("one read of a crowded group is bounded, keeps the best-measured models and says it left some out", async () => {
  const t = await store();
  await t.run(async (ctx) => {
    const empty = { loads: 0, loadFailures: 0, runFailures: 0, speed: [], ttftMs: [], prefillTokensPerSecond: [] };
    const { task, dtype, device, engine, os, transformers } = playgroundRun();
    for (let i = 0; i < 320; i++) {
      await ctx.db.insert("summaries", { key: `${i}`, modelId: `org/m${i}`, task, dtype, device, gpuGroup: "intel/gen-12lp", engine, os, transformers, workload: null, volume: i, runs: i, ...empty });
    }
  });
  const { complete, models } = await board(t);
  assert.equal(complete, false);
  assert.equal(models.length, 300);
  assert.equal(Math.min(...models.map((m) => m.runs)), 20);
});
