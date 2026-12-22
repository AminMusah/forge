import assert from "node:assert/strict";

import { openBrowserChat, send, stop } from "../chat.mjs";
import { FakeWorker } from "../fake-worker.mjs";
import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, openPlayground, playgroundChat, runInPlayground } from "../playground.mjs";
import { expectedKeys, keysOf } from "../run-record.mjs";
import { CHANNEL_MODEL, channelRepoFiles, seedOpenedModel, stubHubRepo, uncache } from "../trap.mjs";
import { askWorker, endedJob, recordWorker, workerTraffic } from "../worker-traffic.mjs";

export const id = "benchmark.record-holds-no-text";
export const feature = "benchmark";
export const layer = "gpu";
export const mode = "hosted";
export const guards = [];
export const files = [
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "lib/playground/bridge.ts",
  "lib/forge-error.ts",
  "lib/tasks.ts",
  "scripts/verify/chat.mjs",
  "scripts/verify/fake-worker.mjs",
  "scripts/verify/playground.mjs",
  "scripts/verify/run-record.mjs",
  "scripts/verify/trap.mjs",
  "scripts/verify/worker-traffic.mjs",
  "package.json",
];
export const asserts =
  "The records of a chat reply, a stopped reply, a playground run, a failed run and a load hold exactly the allowed keys, and none of the marker text put in the prompt, the attached file, its name, the playground's inputs, the model's output and the error";
export const timeoutMs = 10 * 60_000;

const WAIT = { timeout: 5 * 60_000 };
const MARKERS = { prompt: "zebraprompt", fileName: "quartzfile", fileText: "walnutcontent", input: "maplelabel", output: "cobaltoutput", error: "Garneterror" };
const SEGMENTER = { ...CHANNEL_MODEL, id: "verify-fixtures/run-record-segmenter" };
const BROKEN = { ...CHANNEL_MODEL, id: "verify-fixtures/run-record-broken" };

/** Plays what the page's worker really said through this checkout's client, whose reports become records. */
async function recordsOf(traffic, environment) {
  const { generate, preload, run, subscribeJobs } = await importApp("lib/browser-models/index.ts");
  const { runRecord } = await importApp("lib/browser-models/run-record.ts");
  const verbs = {
    generate: ({ spec, messages }, o) => generate(spec, messages, o),
    run: ({ spec, input }, o) => run(spec, input, o),
    preload: ({ spec }, o) => preload(spec, o),
  };
  const reports = [];
  const unsubscribe = subscribeJobs((report) => reports.push(report));
  const NativeWorker = globalThis.Worker;
  globalThis.Worker = FakeWorker;
  try {
    for (const { request, answers, stopped } of traffic) {
      const owner = new AbortController();
      const job = verbs[request.type](request, { signal: owner.signal, onToken() {} }).catch(() => {});
      const { id } = FakeWorker.all.at(-1).sent.at(-1);
      if (stopped) owner.abort();
      for (const answer of answers) FakeWorker.all.at(-1).answer({ ...answer, id });
      await job;
    }
  } finally {
    unsubscribe();
    globalThis.Worker = NativeWorker;
  }
  assert.equal(reports.length, traffic.length, "a job was reported twice or not at all");
  return reports.map((report) => runRecord(report, environment));
}

export async function run({ page, context, evidence, stub }) {
  const labels = Object.fromEntries([0, 1, 2].map((i) => [i, `${MARKERS.output}${i}`]));
  await stubHubRepo(stub, SEGMENTER.id, channelRepoFiles({ labels }));
  await stubHubRepo(stub, BROKEN.id, channelRepoFiles({ op: MARKERS.error }));
  const { defaultModels } = await importApp("lib/models.ts");
  await recordWorker(context);
  const chats = [playgroundChat(SEGMENTER, "record"), playgroundChat(BROKEN, "record-broken")];
  await seedOpenedModel(page, SEGMENTER, { models: [...defaultModels, BROKEN], chats });
  for (const model of [SEGMENTER, BROKEN]) await uncache(page, model.id);

  const input = { ...FIXTURE_INPUTS[SEGMENTER.task](), options: { note: MARKERS.input } };
  const segmented = await runInPlayground(await openPlayground(page, `/c/${chats[0].id}`), input);
  assert.equal(segmented.error, undefined);
  assert.ok(segmented.output.some(({ label }) => label.startsWith(MARKERS.output)), "the model's output never held its marker");
  const { spec } = await endedJob(page, 0, WAIT);
  const { error } = await askWorker(page, { type: "preload", spec }, WAIT);
  assert.equal(error, undefined);
  const traffic = await workerTraffic(page);

  const broken = await runInPlayground(await openPlayground(page, `/c/${chats[1].id}`), input);
  assert.ok(broken.error, "the broken model ran");
  assert.ok((await endedJob(page, 0, WAIT)).error.includes(MARKERS.error), "the failure's text never held its marker");
  traffic.push(...(await workerTraffic(page)));

  await openBrowserChat(page);
  await page.locator('input[type="file"]').setInputFiles({ name: `${MARKERS.fileName}.txt`, mimeType: "text/plain", buffer: Buffer.from(`The password is ${MARKERS.fileText}.`) });
  await send(page, `Repeat the password and the word ${MARKERS.prompt}.`);
  const reply = await endedJob(page, 0, WAIT);
  assert.equal(reply.error, undefined);
  await page.getByRole("button", { name: "Send message" }).waitFor();
  await send(page, `Write a long story about ${MARKERS.prompt}.`);
  await page.waitForFunction(() => window.__verifyWorker.jobs()[1]?.texts > 3, null, WAIT);
  await stop(page, 2_000);
  await endedJob(page, 1, WAIT);
  const [replied, stopped] = await workerTraffic(page);
  traffic.push(replied, { ...stopped, stopped: true });

  const said = JSON.stringify(traffic);
  for (const [where, marker] of Object.entries(MARKERS)) assert.ok(said.includes(marker), `the ${where} marker never reached the worker, so this run proves nothing`);

  const environment = await page.evaluate(async () => {
    const { info } = await navigator.gpu.requestAdapter();
    const { vendor, architecture, device, description } = info;
    return { gpu: { vendor, architecture, device, description }, browser: { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints } };
  });
  const records = await recordsOf(traffic, { ...environment, origin: { kind: "use" } });
  const [played, loaded, failed, chatted, cut] = records;
  for (const [label, record] of Object.entries({ played, loaded, failed, chatted, cut })) {
    assert.ok(record, `${label}: no record`);
    evidence.note(label, record);
    const written = JSON.stringify(record);
    for (const text of [...Object.values(MARKERS), reply.text, environment.browser.userAgent]) {
      assert.ok(!written.toLowerCase().includes(text.toLowerCase()), `${label}: the record holds ${JSON.stringify(text)}`);
    }
    assert.deepEqual(keysOf(record).sort(), expectedKeys(record).toSorted(), `${label}: keys`);
  }
  assert.deepEqual([played, chatted].map((r) => r.outcome.work.kind), ["inference", "generation"]);
  assert.equal(loaded.outcome.load.source, "memory");
  assert.deepEqual([failed.outcome, failed.device], [{ result: "failed", phase: "load", code: "bad-export" }, "wasm"]);
  assert.deepEqual(cut.outcome, { result: "stopped" });
}
