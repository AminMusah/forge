import assert from "node:assert/strict";

import { pretendStore } from "../benchmark-server.mjs";
import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, playgroundChat, playgroundFrame, runInPlayground } from "../playground.mjs";
import { expectedKeys, keysOf } from "../run-record.mjs";
import { CHANNEL_MODEL, REFUSING_MODEL, channelRepoFiles, refusingRepoFiles, seedOpenedModel, stubHubRepo } from "../trap.mjs";
import { recordWorker } from "../worker-traffic.mjs";

export const id = "benchmark.standard-run";
export const feature = "benchmark";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds.
export const mode = "local";
export const guards = [];
export const files = [
  "app/layout.tsx",
  "components/benchmark/**",
  "components/chat/chat-view.tsx",
  "components/chat/model-chip.tsx",
  "components/chat/playground-view.tsx",
  "components/modals/benchmark-modal.tsx",
  "components/modals/modal-provider.tsx",
  "components/ui/dialog.tsx",
  "hooks/use-benchmark-offer-store.ts",
  "hooks/use-modal-store.ts",
  "hooks/use-model-store.ts",
  "hooks/use-own-benchmark-store.ts",
  "hooks/use-run-sharing-store.ts",
  "lib/benchmark/**",
  "lib/deployment/**",
  "lib/browser-models/**",
  "lib/lifetime.ts",
  "public/benchmark/**",
  "scripts/verify/benchmark-server.mjs",
  "scripts/verify/playground.mjs",
  "scripts/verify/run-record.mjs",
  "scripts/verify/trap.mjs",
  "scripts/verify/worker-traffic.mjs",
  "package.json",
];
export const asserts =
  "After a model's first load its benchmark is offered once and starts only when asked; a whole playground benchmark sends one standard record, the median of its five measured runs, and the person's next run is recorded as use; cancelling it, leaving the tab during a run or starting another job sends nothing for it; a second benchmark of a model within 24 hours says so and sends nothing, a failure included; a model that fails sends one failure, which doesn't stop a later result; with sharing off, under Global Privacy Control or without a store it shows its result and sends nothing. It fits 390 px in both themes and works from the keyboard";
export const timeoutMs = 8 * 60_000;

const GRAPH = "onnx/model_quantized.onnx";
const HELD_MODEL = { ...CHANNEL_MODEL, id: "verify-fixtures/segformer-held-benchmark", name: "Held Segmenter" };
const CHATS = Object.fromEntries([CHANNEL_MODEL, REFUSING_MODEL, HELD_MODEL].map((model, i) => [model.id, playgroundChat(model, `benchmark-${i}`)]));
const STANDARD = { kind: "standard", workload: "playground-v1" };
const VIEWS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };
/** Longer than a record takes to leave the page. */
const QUIET_MS = 1_000;

/** Runs before the app: an adapter for a machine without one, a visibility the check sets, and jobs that can be made slow. */
function instrument() {
  if (window.top !== window) return;
  const info = { vendor: "verify", architecture: "fake-1" };
  Object.defineProperty(navigator, "gpu", { configurable: true, value: { requestAdapter: async () => ({ info }) } });
  window.__hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => window.__hidden });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (window.__hidden ? "hidden" : "visible") });
  window.__setHidden = (hidden) => {
    window.__hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  };
  window.__slowMs = 0;
  const Recorded = window.Worker;
  window.Worker = class extends Recorded {
    postMessage(message, ...rest) {
      if (message?.type === "run" && window.__slowMs) setTimeout(() => super.postMessage(message, ...rest), window.__slowMs);
      else super.postMessage(message, ...rest);
    }
  };
}

export async function run({ page: home, context, evidence, stub }) {
  const { runRecordSchema } = await importApp("lib/browser-models/run-record.ts");
  const { implausible } = await importApp("lib/benchmark/plausible.ts");
  const { defaultModels } = await importApp("lib/models.ts");
  await stubHubRepo(stub, CHANNEL_MODEL.id, channelRepoFiles());
  await stubHubRepo(stub, REFUSING_MODEL.id, refusingRepoFiles());
  const held = await stubHubRepo(stub, HELD_MODEL.id, channelRepoFiles(), { hold: [GRAPH] });
  await recordWorker(context);
  await context.addInitScript(instrument);
  const sent = [];
  await stub(/\/api\/runs$/, (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: "stored" }) });
  });
  await pretendStore(context);
  await seedOpenedModel(home, CHANNEL_MODEL, { models: [...defaultModels, REFUSING_MODEL, HELD_MODEL], chats: Object.values(CHATS) });

  const visit = async (model, { answer = "on", before } = {}) => {
    await home.evaluate((answer) => localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer }, version: 1 })), answer);
    const tab = await context.newPage();
    if (before) await tab.addInitScript(before);
    await tab.goto(`/c/${CHATS[model.id].id}?forge-device=wasm`);
    const frame = await playgroundFrame(tab);
    const dialog = tab.getByRole("dialog");
    return {
      tab,
      dialog,
      use: () => runInPlayground(frame, FIXTURE_INPUTS[model.task]()),
      jobs: () => tab.evaluate(() => window.__verifyWorker.jobs()),
      offer: tab.getByRole("region", { name: "Benchmark offer" }),
      status: dialog.getByRole("status"),
      openFromMenu: async () => {
        await tab.locator("form").getByRole("button", { name: model.name }).click();
        await tab.getByRole("menuitem", { name: "Benchmark on my device" }).click();
        await dialog.getByRole("button", { name: "Start" }).waitFor();
      },
      start: () => dialog.getByRole("button", { name: "Start" }).click(),
      says: async (text, why) => assert.ok(await dialog.getByText(text).waitFor({ timeout: 5_000 }).then(() => true, () => false), `${why}; the dialog says: ${await dialog.innerText()}`),
      settled: () => dialog.getByRole("button", { name: "Done" }).waitFor({ timeout: 60_000 }),
    };
  };
  /** Another tab writing the store, as the browser would tell this one: what was shared, that many hours ago. */
  const sharedHoursAgo = (hours, ending = "worked", model = CHANNEL_MODEL) =>
    home.evaluate(
      ([ending, id, at]) =>
        localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer: "on", benchmarks: { [ending]: { [id]: at } } }, version: 1 })),
      [ending, model.id, Date.now() - hours * 60 * 60_000]
    );
  const sentBy = async (tab, act) => {
    const before = sent.length;
    await act();
    await tab.waitForTimeout(QUIET_MS);
    return sent.slice(before);
  };
  const inView = async (tab, locator) => {
    const box = await locator.boundingBox();
    const { width, height } = tab.viewportSize();
    return Boolean(box) && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
  };

  const first = await visit(CHANNEL_MODEL);
  assert.equal(await first.offer.count(), 0, "a model that never loaded is offered a benchmark");
  assert.equal((await sentBy(first.tab, first.use)).length, 1);
  await first.offer.waitFor();
  assert.equal((await first.jobs()).length, 1, "the benchmark started by itself");
  for (const [view, size] of Object.entries(VIEWS)) {
    await first.tab.setViewportSize(size);
    for (const theme of ["dark", "light"]) {
      await first.tab.evaluate((theme) => (document.documentElement.className = document.documentElement.className.replace(/\b(dark|light)\b/, theme)), theme);
      assert.ok(await inView(first.tab, first.offer), `${view}: the offer is cut off`);
      assert.ok(await inView(first.tab, first.tab.getByRole("textbox")), `${view}: the offer pushed the composer out of view`);
      await evidence.screenshot(`offer-${view}-${theme}`, first.tab);
    }
  }
  await first.tab.setViewportSize(VIEWS.desktop);

  await first.offer.getByRole("button", { name: "Benchmark on my device" }).focus();
  await first.tab.keyboard.press("Enter");
  await first.dialog.getByRole("button", { name: "Start" }).waitFor();
  assert.equal((await first.jobs()).length, 1, "opening the dialog started the benchmark");
  evidence.note("plan", await first.dialog.innerText());
  const whole = await sentBy(first.tab, async () => {
    await first.dialog.getByRole("button", { name: "Start" }).focus();
    await first.tab.keyboard.press("Enter");
    await first.settled();
    await first.says("Shared with the community benchmark.", "a benchmark nothing disturbed wasn't shared");
  });
  const jobs = (await first.jobs()).slice(1);
  assert.deepEqual(jobs.map((job) => job.type), ["preload", ...Array(6).fill("run")], "a playground benchmark is a load, a warm-up and five runs");
  const measured = jobs.slice(2).map((job) => job.stats.inferenceMs);
  evidence.note("measured runs", measured);
  assert.equal(whole.length, 1, `one benchmark sent ${whole.length} records`);
  const [record] = whole;
  assert.deepEqual(record.origin, STANDARD);
  assert.equal(record.outcome.work.inferenceMs, measured.toSorted((a, b) => a - b)[2], "the record isn't the median of the measured runs");
  const own = () => home.evaluate(() => JSON.parse(localStorage.getItem("forge-own-benchmarks")).state.speeds);
  assert.deepEqual(Object.values(await own()), [record.outcome.work.inferenceMs], "the browser doesn't keep its own result");
  assert.ok(Object.keys(await own())[0].includes(CHANNEL_MODEL.id));
  assert.deepEqual(keysOf(record).sort(), [...expectedKeys(record), "origin.workload"].sort());
  assert.deepEqual(runRecordSchema.parse(record), record);
  assert.equal(implausible(record), null, "the server would refuse the record");
  assert.match(await first.dialog.innerText(), /Median of 5 runs on a sample photo[\s\S]*ms/);
  assert.equal(await first.tab.evaluate(() => document.activeElement?.textContent), "Median of 5 runs on a sample photo", "the keyboard's place was lost when the result came");
  evidence.note("result", await first.dialog.innerText());
  await first.tab.keyboard.press("Escape");
  await first.dialog.waitFor({ state: "detached" });
  assert.equal(await first.offer.count(), 0, "the offer stays after it was taken");
  assert.deepEqual((await sentBy(first.tab, first.use)).map((r) => r.origin), [{ kind: "use" }], "a person's run after a benchmark");

  const repeated = await sentBy(first.tab, async () => {
    await first.openFromMenu();
    await first.says(/already shared a benchmark of this model in the last 24 hours, so/, "the plan promises to share a second one");
    await first.start();
    await first.settled();
    await first.says("Not shared, because this browser already shared a benchmark of this model in the last 24 hours.", "a second benchmark in a day");
    await evidence.screenshot("shared-today", first.tab);
    await first.dialog.getByRole("button", { name: "Done" }).click();
  });
  assert.deepEqual(repeated, [], "one browser sent two benchmarks of a model in a day");
  assert.equal(await home.evaluate((id) => typeof JSON.parse(localStorage.getItem("forge-run-sharing")).state.benchmarks.worked[id], CHANNEL_MODEL.id), "number", "a reload would forget what was shared");
  await sharedHoursAgo(23);
  await first.openFromMenu();
  await first.says(/already shared a benchmark/, "23 hours later");
  await first.dialog.getByRole("button", { name: "Not now" }).click();
  // From here on only what each case does can keep a record back.
  await sharedHoursAgo(25);

  await first.tab.evaluate(() => (window.__slowMs = 700));
  /** Starts from the menu and returns once a measured run is under way. */
  const midRun = async (visitor) => {
    await visitor.openFromMenu();
    await visitor.says(/^The result is shared with/, "the day's limit would hide what this case tests");
    await visitor.start();
    await visitor.status.filter({ hasText: "Measured run 2 of 5" }).waitFor({ timeout: 30_000 });
  };
  const cancelled = await sentBy(first.tab, async () => {
    await midRun(first);
    await evidence.screenshot("running", first.tab);
    const moving = await first.tab.evaluate(() => ({
      animations: document.getAnimations().filter((a) => a.playState === "running").map((a) => a.animationName ?? a.transitionProperty ?? "script"),
      canvases: document.querySelectorAll("[role=dialog] canvas").length,
    }));
    assert.deepEqual(moving, { animations: [], canvases: 0 }, "the page animates on the GPU it is measuring");
    await first.dialog.getByRole("button", { name: "Cancel" }).click();
    await first.dialog.waitFor({ state: "detached" });
    const count = (await first.jobs()).length;
    await first.tab.waitForTimeout(2_000);
    assert.ok((await first.jobs()).length <= count + 1, "the benchmark went on after Cancel");
  });
  assert.deepEqual(cancelled, [], "a cancelled benchmark sent a record");

  const hidden = await sentBy(first.tab, async () => {
    await midRun(first);
    await first.tab.evaluate(() => window.__setHidden(true));
    await first.tab.evaluate(() => window.__setHidden(false));
    await first.settled();
    await first.says(/went to the background/, "it kept the numbers of a tab in the background");
    await first.dialog.getByRole("button", { name: "Close" }).first().click();
  });
  assert.deepEqual(hidden, [], "a benchmark the browser slowed down sent a record");

  const interrupted = await sentBy(first.tab, async () => {
    await midRun(first);
    const { error } = await first.use();
    assert.equal(error, undefined, "the person's own run failed because of the benchmark");
    await first.settled();
    await first.says(/Another model job started/, "it kept numbers another job disturbed");
  });
  assert.deepEqual(interrupted.map((r) => r.origin), [{ kind: "use" }], "a run the person started must be the only record of an interrupted benchmark");
  await first.tab.close();

  const again = await visit(CHANNEL_MODEL);
  await again.use();
  await again.tab.waitForTimeout(QUIET_MS);
  assert.equal(await again.offer.count(), 0, "the offer came back on a later visit");
  await again.tab.close();

  const failing = await visit(REFUSING_MODEL);
  const failure = await sentBy(failing.tab, async () => {
    await failing.openFromMenu();
    await failing.start();
    await failing.settled();
  });
  assert.deepEqual(failure.map((r) => [r.origin, r.outcome]), [[STANDARD, { result: "failed", phase: "run", code: "unknown" }]], "a model that fails its benchmark is one failure");
  const failedAgain = await sentBy(failing.tab, async () => {
    await failing.dialog.getByRole("button", { name: "Try again" }).click();
    await failing.dialog.getByRole("button", { name: "Cancel" }).waitFor();
    await failing.settled();
  });
  assert.deepEqual(failedAgain, [], "one browser sent the same failure twice in a day");
  await failing.tab.close();

  const loading = await visit(HELD_MODEL);
  await sharedHoursAgo(1, "failed", HELD_MODEL);
  const away = await sentBy(loading.tab, async () => {
    await loading.openFromMenu();
    await loading.start();
    await held.requested(GRAPH);
    await loading.tab.evaluate(() => window.__setHidden(true));
    held.release(GRAPH);
    await loading.tab.waitForFunction(() => window.__verifyWorker.jobs()[0].endedAt);
    await loading.tab.waitForTimeout(500);
    assert.equal((await loading.jobs()).length, 1, "it measured in a background tab");
    await loading.tab.evaluate(() => window.__setHidden(false));
    await loading.settled();
  });
  assert.deepEqual(away.map((r) => [r.origin, r.outcome.load.source, r.outcome.work.firstRun]), [[STANDARD, "download", false]], "leaving the tab during the download must cost nothing");
  assert.equal(implausible(away[0]), null);
  await loading.tab.close();

  const quiet = {
    "sharing is off": [{ answer: "off" }, "Not shared, because sharing is turned off."],
    "the browser sends Global Privacy Control": [
      { before: () => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }) },
      "Not shared, because your browser sends the Global Privacy Control signal.",
    ],
    "the server has no store": [
      { before: () => new MutationObserver(() => document.documentElement.removeAttribute("data-run-store")).observe(document, { childList: true }) },
      "Not shared. It stays on this device.",
    ],
  };
  for (const [why, [options, says]] of Object.entries(quiet)) {
    const visitor = await visit(CHANNEL_MODEL, options);
    const records = await sentBy(visitor.tab, async () => {
      await visitor.openFromMenu();
      await visitor.says("The result is not shared. It stays on this device.", `although ${why}`);
      await visitor.start();
      await visitor.settled();
      await visitor.says(says, `although ${why}`);
      assert.match(await visitor.dialog.innerText(), /One run\s+[\d.]+ m?s/, `${why}: no result`);
    });
    assert.deepEqual(records, [], `a record left although ${why}`);
    if (why === "sharing is off") {
      for (const [view, size] of Object.entries(VIEWS)) {
        await visitor.tab.setViewportSize(size);
        assert.ok(await inView(visitor.tab, visitor.dialog), `${view}: the result is cut off`);
        await evidence.screenshot(`not-shared-${view}`, visitor.tab);
      }
    }
    await visitor.tab.close();
  }
}
