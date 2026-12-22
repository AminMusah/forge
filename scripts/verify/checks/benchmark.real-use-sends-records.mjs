import assert from "node:assert/strict";

import { SECRET, movableClock, pretendStore, skipMinute, standIns, startBuild } from "../benchmark-server.mjs";
import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, openPlayground, playgroundChat, runInPlayground } from "../playground.mjs";
import { expectedKeys, keysOf } from "../run-record.mjs";
import { CHANNEL_MODEL, channelRepoFiles, seedOpenedModel, stubHubRepo } from "../trap.mjs";

export const id = "benchmark.real-use-sends-records";
export const feature = "benchmark";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so the page is next dev's. Its records go to the production route.
export const mode = "local";
export const guards = [];
export const files = [
  "app/api/runs/**",
  "app/layout.tsx",
  "components/benchmark/**",
  "components/hydration-gate.tsx",
  "components/modals/providers-modal.tsx",
  "convex/**",
  "hooks/use-run-sharing-store.ts",
  "lib/api/**",
  "lib/benchmark/**",
  "lib/deployment/**",
  "lib/browser-models/**",
  "lib/forge-error.ts",
  "lib/persisted.ts",
  "lib/playground/bridge.ts",
  "scripts/verify/benchmark-server.mjs",
  "scripts/verify/playground.mjs",
  "scripts/verify/run-record.mjs",
  "scripts/verify/trap.mjs",
  "package.json",
];
export const asserts =
  "A finished playground run sends exactly one record, up to six a minute however often a playground runs its model, whose keys are the schema's and which holds none of the text put in the run; nothing is sent before the notice was on screen, after turning it off (even in another tab, with the model still running), under Global Privacy Control, when the browser can't store the answer, or once the server says it has no store; a store that hangs, fails or can't be reached changes nothing for the run";
export const timeoutMs = 8 * 60_000;

const MARKERS = { output: "cobaltoutput", option: "maplelabel", chat: "zebraprompt" };
const ANSWER = "forge-run-sharing";
const GRAPH = "onnx/model_quantized.onnx";
const SLOW_MODEL = { ...CHANNEL_MODEL, id: "verify-fixtures/segformer-held" };
const CUT_MODEL = { ...CHANNEL_MODEL, id: "verify-fixtures/segformer-cut-off" };
const CHATS = [
  { ...playgroundChat(CHANNEL_MODEL, "shared"), title: `Verify ${MARKERS.chat}` },
  playgroundChat(SLOW_MODEL, "held"),
  playgroundChat(CUT_MODEL, "cut-off"),
];
/** Longer than a record takes to leave the page. */
const QUIET_MS = 1_000;

export async function run({ page: home, context, evidence, stub, console: consoleEntries }) {
  const { runRecordSchema } = await importApp("lib/browser-models/run-record.ts");
  const { defaultModels } = await importApp("lib/models.ts");
  const files = channelRepoFiles({ labels: Object.fromEntries([0, 1, 2].map((i) => [i, `${MARKERS.output}${i}`])) });
  await stubHubRepo(stub, CHANNEL_MODEL.id, files);
  const held = await stubHubRepo(stub, SLOW_MODEL.id, files, { hold: [GRAPH] });
  await stubHubRepo(stub, CUT_MODEL.id, files);
  await stub(new RegExp(`${CUT_MODEL.id}/.*\\.onnx$`), (route) => route.abort("connectionreset"));

  const backend = await standIns({ hub: (id) => ({ status: 200, body: { id, private: false, pipeline_tag: CHANNEL_MODEL.task } }) });
  const store = await startBuild({ env: { NEXT_PUBLIC_CONVEX_URL: backend.url, BENCHMARK_WRITE_SECRET: SECRET }, hubURL: backend.url });
  const route = `http://127.0.0.1:${new URL(store.baseURL).port}/api/runs`;

  const sent = [];
  const toStore = async (request) => {
    const answer = await fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: request.postData() });
    return { status: answer.status, contentType: "application/json", body: await answer.text() };
  };
  let answerWith = toStore;
  let hangUp;
  await stub(/\/api\/runs$/, async (route) => {
    sent.push(route.request().postData());
    // A failed check stops the store with posts still under way.
    const answer = await answerWith(route.request()).catch(() => "dropped");
    return answer === "dropped" ? route.abort() : route.fulfill(answer);
  });
  await pretendStore(context);

  await seedOpenedModel(home, CHANNEL_MODEL, { models: [...defaultModels, SLOW_MODEL, CUT_MODEL], chats: CHATS });

  /** A new tab on a playground, as someone who gave `answer` before (null: never asked). */
  const visit = async ({ chat = CHATS[0], answer = null, before } = {}) => {
    await home.evaluate(
      ([key, answer]) => (answer ? localStorage.setItem(key, JSON.stringify({ state: { answer }, version: 1 })) : localStorage.removeItem(key)),
      [ANSWER, answer]
    );
    const tab = await context.newPage();
    if (before) await tab.addInitScript(before);
    const frame = await openPlayground(tab, `/c/${chat.id}?forge-device=wasm`);
    return { tab, segment: (input = {}) => runInPlayground(frame, { ...FIXTURE_INPUTS[CHANNEL_MODEL.task](), options: { note: MARKERS.option }, ...input }) };
  };
  const notice = (tab) => tab.getByRole("region", { name: "Sharing benchmark results" });
  const setting = (tab) => tab.getByRole("switch", { name: "Share benchmark results" });
  const openSettings = async (tab) => {
    await tab.getByRole("button", { name: /^Providers/ }).click();
    await setting(tab).waitFor();
  };
  const worked = ({ error, output }, label) => {
    assert.equal(error, undefined, `${label}: the run failed: ${error}`);
    assert.ok(output.length > 0, `${label}: the run returned nothing`);
  };
  /** Runs, then returns the records that left because of it. */
  const sentBy = async (tab, act) => {
    const before = sent.length;
    await act();
    await tab.waitForTimeout(QUIET_MS);
    return sent.slice(before).map((body) => JSON.parse(body));
  };

  try {
    const first = await visit({ before: () => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (window.__onScreen ? "visible" : "hidden") }) });
    await notice(first.tab).waitFor();
    assert.deepEqual(await sentBy(first.tab, async () => worked(await first.segment(), "in a background tab")), [], "a record left before the notice was on anyone's screen");
    await first.tab.evaluate(() => {
      window.__onScreen = true;
      document.dispatchEvent(new Event("visibilitychange"));
    });

    const [record, ...more] = await sentBy(first.tab, async () => worked(await first.segment(), "with the notice up"));
    assert.ok(record, "a finished run sent nothing");
    assert.deepEqual(more, [], "one run sent several records");
    evidence.note("record", record);
    assert.deepEqual(keysOf(record).sort(), expectedKeys(record).toSorted());
    assert.deepEqual(runRecordSchema.parse(record), record);
    assert.deepEqual([record.modelId, record.device, record.origin, record.outcome.work.kind], [CHANNEL_MODEL.id, "wasm", { kind: "use" }, "inference"]);
    const { runs } = await backend.stored();
    assert.deepEqual(runs.map((run) => run.record), [record], "the store holds something other than what the page sent");

    const [bad] = await sentBy(first.tab, async () => {
      const { code, error } = await first.segment({ image: "data:image/png;base64,AAAA" });
      assert.equal(code, "unreadable-image", error);
    });
    assert.deepEqual(bad.outcome, { result: "failed", phase: "run", code: "unreadable-image" });
    assert.equal((await sentBy(first.tab, async () => worked(await first.segment(), "after a bad image"))).at(0).outcome.load.source, "memory", "a bad image cost the warm model");
    await first.tab.close();

    const cut = await visit({ chat: CHATS[2], answer: "on" });
    assert.equal(await notice(cut.tab).count(), 0, "someone who answered is asked again");
    const [interrupted] = await sentBy(cut.tab, async () => {
      const { code, error } = await cut.segment();
      assert.equal(code, "download-failed", error);
      evidence.note("a cut download", error);
    });
    assert.deepEqual(interrupted.outcome, { result: "failed", phase: "load", code: "download-failed" });
    await cut.tab.close();

    const running = await visit({ chat: CHATS[1] });
    await notice(running.tab).waitFor();
    const lateRecords = await sentBy(running.tab, async () => {
      const result = running.segment();
      result.catch(() => {});
      await held.requested(GRAPH);
      await home.reload();
      await notice(home).getByRole("button", { name: "Don't share" }).click();
      const heard = await notice(running.tab).waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false);
      assert.ok(heard, "turning it off in one tab doesn't reach another");
      held.release(GRAPH);
      worked(await result, "turned off in another tab meanwhile");
    });
    assert.deepEqual(lateRecords, [], "a job already running when sharing was turned off still sent its record");

    await running.tab.reload();
    await openSettings(running.tab);
    assert.equal(await setting(running.tab).isChecked(), false, "the answer didn't survive a reload");
    await running.tab.close();

    const toggled = await visit({ answer: "off" });
    assert.deepEqual(await sentBy(toggled.tab, async () => worked(await toggled.segment(), "turned off before")), []);
    await openSettings(toggled.tab);
    await setting(toggled.tab).click();
    assert.equal((await sentBy(toggled.tab, async () => worked(await toggled.segment(), "turned on"))).length, 1, "turning it on takes a reload");
    await setting(toggled.tab).click();
    assert.deepEqual(await sentBy(toggled.tab, async () => worked(await toggled.segment(), "turned off again")), []);
    await toggled.tab.close();

    const refusing = await visit({ answer: "on", before: () => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }) });
    assert.deepEqual(await sentBy(refusing.tab, async () => worked(await refusing.segment(), "under GPC")), [], "a record left under Global Privacy Control");
    assert.equal(await notice(refusing.tab).count(), 0);
    await openSettings(refusing.tab);
    assert.deepEqual([await setting(refusing.tab).isChecked(), await setting(refusing.tab).isDisabled()], [false, true]);
    await refusing.tab.getByText(/Off, because your browser sends the Global Privacy Control signal/).waitFor();
    await refusing.tab.close();

    const forgetful = await visit({
      before: () => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === "forge-run-sharing") throw new DOMException("full", "QuotaExceededError");
          setItem.call(this, key, value);
        };
      },
    });
    assert.deepEqual(await sentBy(forgetful.tab, async () => worked(await forgetful.segment(), "without storage")), [], "a record left a browser that can't remember an answer");
    assert.equal(await notice(forgetful.tab).count(), 0, "someone is asked a question whose answer can't be kept");
    await forgetful.tab.close();

    const live = await visit({ answer: "on", before: movableClock });
    const frames = await sentBy(live.tab, async () => {
      for (let i = 1; i <= 9; i++) worked(await live.segment(), `frame ${i}`);
    });
    assert.equal(frames.length, 6, "a playground that runs its model over and over must send six records a minute, and no more");
    await skipMinute(live.tab);
    assert.equal((await sentBy(live.tab, async () => worked(await live.segment(), "a minute later"))).length, 1, "a tab that reached the limit never sends again");
    await live.tab.close();

    const quietFrom = consoleEntries.length;
    const unlucky = await visit({ answer: "on" });
    worked(await unlucky.segment(), "warming up");
    const hanging = new Promise((resolve) => (hangUp = resolve));
    answerWith = () => hanging;
    const whileHanging = await sentBy(unlucky.tab, async () => {
      for (const label of ["first", "second", "third"]) worked(await unlucky.segment(), `${label} run while the store hangs`);
    });
    assert.equal(whileHanging.length, 1, "a store that hangs must hold one connection at most");
    const bad502 = { status: 502, contentType: "text/html", body: "<html>bad gateway</html>" };
    answerWith = async () => bad502;
    assert.equal((await sentBy(unlucky.tab, async () => hangUp("dropped"))).length, 2, "the runs that waited are sent once each");
    for (const answer of [bad502, "dropped"]) {
      answerWith = async () => answer;
      assert.equal((await sentBy(unlucky.tab, async () => worked(await unlucky.segment(), "with a failing store"))).length, 1, "a failed post was retried");
    }
    // A new tab, whose minute is unused.
    const storeless = await visit({ answer: "on" });
    answerWith = async () => ({ status: 200, contentType: "application/json", body: JSON.stringify({ result: "not-configured" }) });
    assert.equal((await sentBy(storeless.tab, async () => worked(await storeless.segment(), "without a store"))).length, 1);
    assert.deepEqual(await sentBy(storeless.tab, async () => worked(await storeless.segment(), "without a store, again")), [], "a server with no store is asked again");
    // Chrome itself logs a request that failed, an adapter option it ignores on Windows, and a machine without an adapter. Nothing else may speak up.
    const noise = consoleEntries.slice(quietFrom).filter(({ type, text }) => /error|warning/.test(type) && !/^(Failed to load resource|The powerPreference option|No available adapters)/.test(text));
    assert.deepEqual(noise, [], "a failing store made noise in the console");

    for (const body of sent) {
      for (const marker of Object.values(MARKERS)) assert.ok(!body.toLowerCase().includes(marker), `a record holds ${marker}`);
    }
    evidence.note("records sent", sent.length);
  } finally {
    hangUp?.("dropped");
    store.stop();
    backend.close();
  }
}
