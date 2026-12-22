import assert from "node:assert/strict";

import { pretendStore } from "../benchmark-server.mjs";
import { openBrowserChat, send } from "../chat.mjs";
import { importApp } from "../harness.mjs";
import { endedJob, recordWorker, workerTraffic } from "../worker-traffic.mjs";

export const id = "benchmark.standard-chat";
export const feature = "benchmark";
export const layer = "gpu";
export const mode = "hosted";
export const guards = [];
export const files = [
  "components/benchmark/**",
  "components/chat/model-chip.tsx",
  "components/modals/benchmark-modal.tsx",
  "hooks/use-own-benchmark-store.ts",
  "hooks/use-run-sharing-store.ts",
  "lib/benchmark/**",
  "lib/deployment/**",
  "lib/browser-models/**",
  "lib/lifetime.ts",
  "scripts/verify/benchmark-server.mjs",
  "scripts/verify/chat.mjs",
  "scripts/verify/worker-traffic.mjs",
  "package.json",
];
export const asserts =
  "Benchmarking the on-device chat model from the model menu runs the chat-v1 prompt once to warm up and three times measured, exactly 128 new tokens each, and sends one standard record whose numbers are the medians of the three; the dialog shows them with the GPU group; cancelling mid-reply stops the model and sends nothing, and the next message is recorded as use";
export const timeoutMs = 15 * 60_000;

const WAIT = { timeout: 10 * 60_000 };
const QUIET_MS = 1_500;
const middle = (values) => values.toSorted((a, b) => a - b)[1];

export async function run({ page, context, evidence, stub }) {
  const { CHAT_V1, CHAT_PROMPT_TOKENS } = await importApp("lib/benchmark/workloads.ts");
  const { implausible } = await importApp("lib/benchmark/plausible.ts");
  const sent = [];
  await stub(/\/api\/runs$/, (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: "stored" }) });
  });
  await pretendStore(context);
  await recordWorker(context);
  // The warm profile keeps localStorage between runs, an earlier answer included.
  await context.addInitScript(() => window.top === window && localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer: "on" }, version: 1 })));
  const model = await openBrowserChat(page);
  const dialog = page.getByRole("dialog");
  const start = async () => {
    await page.locator("form").getByRole("button", { name: model.name }).click();
    await page.getByRole("menuitem", { name: "Benchmark on my device" }).click();
    evidence.note("plan", await dialog.innerText());
    await dialog.getByRole("button", { name: "Start" }).click();
  };

  await start();
  await dialog.getByRole("status").filter({ hasText: "Measured run 2 of 3" }).waitFor(WAIT);
  await evidence.screenshot("running");
  await dialog.getByRole("button", { name: "Done" }).waitFor(WAIT);
  await dialog.getByText("Shared with the community benchmark.").waitFor();
  await page.waitForTimeout(QUIET_MS);
  const said = await dialog.innerText();
  evidence.note("result", said);
  await evidence.screenshot("result");

  const [load, ...replies] = await workerTraffic(page);
  assert.equal(load.request.type, "preload");
  assert.equal(replies.length, 4, "one warm-up and three measured runs");
  for (const { request } of replies) {
    assert.deepEqual([request.type, request.exactNewTokens], ["generate", 128]);
    assert.deepEqual(request.messages, [{ role: "user", content: CHAT_V1.prompt }]);
  }
  const statsOf = ({ answers }) => answers.find((answer) => answer.type === "stats").stats;
  const measured = replies.slice(1).map(statsOf);
  evidence.note("measured runs", measured.map(({ ttftMs, prefillTokensPerSecond, decodeTokensPerSecond }) => ({ ttftMs, prefillTokensPerSecond, decodeTokensPerSecond })));
  assert.deepEqual(measured.map((run) => [run.newTokens, run.firstRun, run.load.source]), Array(3).fill([128, false, "memory"]));

  assert.equal(sent.length, 1, `one benchmark sent ${sent.length} records`);
  const [record] = sent;
  evidence.note("record", record);
  assert.deepEqual(record.origin, { kind: "standard", workload: "chat-v1" });
  assert.equal(implausible(record), null, "the server would refuse the record");
  const { work } = record.outcome;
  assert.equal(work.newTokens, 128);
  assert.ok(work.promptTokens >= CHAT_PROMPT_TOKENS.min && work.promptTokens <= CHAT_PROMPT_TOKENS.max, `the prompt was ${work.promptTokens} tokens`);
  assert.deepEqual(record.outcome.load, statsOf(load).load, "the record doesn't say how the benchmark got its model");
  for (const key of ["ttftMs", "prefillTokensPerSecond", "decodeTokensPerSecond"]) {
    assert.equal(work[key], middle(measured.map((run) => run[key])), `${key} isn't the median of the three runs`);
  }
  assert.ok(said.includes(`${record.gpu.vendor} ${record.gpu.architecture}`), "the result doesn't name the device group");

  await dialog.getByRole("button", { name: "Close" }).first().click();
  // Forget the day's one shared benchmark, so that only Cancel can keep the next record back.
  await page.evaluate(() => {
    localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer: "on" }, version: 1 }));
    window.dispatchEvent(new StorageEvent("storage", { key: "forge-run-sharing" }));
  });
  await start();
  await page.waitForFunction(() => window.__verifyWorker.jobs()[6]?.texts > 3, null, WAIT);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  await endedJob(page, 6, WAIT);
  await page.waitForTimeout(QUIET_MS);
  const jobs = await page.evaluate(() => window.__verifyWorker.jobs().map(({ stats }) => stats?.newTokens));
  assert.equal(jobs.length, 7, "the benchmark went on after Cancel");
  assert.ok(!(jobs[6] >= 128), "the model finished its reply after Cancel");
  assert.equal(sent.length, 1, "a cancelled benchmark sent a record");

  await send(page, "Say hello.");
  await endedJob(page, 7, WAIT);
  await page.waitForTimeout(QUIET_MS);
  assert.deepEqual(sent.slice(1).map((r) => r.origin), [{ kind: "use" }], "a person's message after a benchmark");
}
