import assert from "node:assert/strict";

import { movableClock, pretendStore, skipMinute } from "../benchmark-server.mjs";
import { content, openFromSidebar, seedChats, send } from "../budgets.mjs";
import { importApp } from "../harness.mjs";
import { pretendWebGPU } from "../layout.mjs";
import { jobsSent, standInModel, steerModel } from "../stand-in-model.mjs";

export const id = "benchmark.one-record-per-reply";
export const feature = "benchmark";
export const layer = "ci";
// next dev too: StrictMode mounts an opened chat twice.
export const mode = "both";
export const guards = [];
export const files = [
  "components/benchmark/run-sharing-notice.tsx",
  "components/chat/chat-view.tsx",
  "components/chat/model-chip.tsx",
  "hooks/use-conversation.ts",
  "hooks/use-run-sharing-store.ts",
  "lib/benchmark/**",
  "lib/deployment/**",
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "lib/conversation.ts",
  "lib/lifetime.ts",
  "lib/transport-kind.ts",
  "scripts/verify/benchmark-server.mjs",
  "scripts/verify/budgets.mjs",
  "scripts/verify/stand-in-model.mjs",
  "package.json",
];
export const asserts =
  "Each on-device chat reply sends one record, under the model that wrote it: a finished one, one cut off by switching model, one stopped, one regenerated, one that failed and its retry, and one that finishes after its chat was left. A message that first failed for want of a token sends one once an on-device model answers it, and none when the token arrives";
export const timeoutMs = 240_000;

/** Longer than a record takes to leave the page. */
const QUIET_MS = 1_000;
const SECOND = { id: "verify-fixtures/second-chat-model", name: "Second Chat", description: "A Hub model the user opened", task: "text-generation", runtime: "browser", dtype: "q4" };
const WORKED = "worked";
const STOPPED = "stopped";

export async function run({ page, context, evidence, stub }) {
  const { runRecordSchema } = await importApp("lib/browser-models/run-record.ts");
  const { implausible } = await importApp("lib/benchmark/plausible.ts");
  const { defaultModels } = await importApp("lib/models.ts");
  const first = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  const router = defaultModels.find((m) => m.task === "text-generation" && m.runtime !== "browser");
  const chat = { id: "verify-records", title: "Verify records", updatedAt: "2026-01-01", modelId: first.id, messages: [] };

  const sent = [];
  await stub(/\/api\/runs$/, (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: "stored" }) });
  });
  await stub(/\/api\/token$/, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ hasToken: true, name: "verify" }) })
      : route.fallback()
  );
  await pretendWebGPU(context);
  await pretendStore(context);
  await standInModel(context);
  await context.addInitScript(movableClock);
  await seedChats(context, [chat]);
  await context.addInitScript((opened) => {
    if (window.top !== window) return;
    localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer: "on" }, version: 1 }));
    if (!localStorage.getItem("forge-models")) {
      localStorage.setItem("forge-models", JSON.stringify({ state: { selectedId: "", opened: { [opened.id]: opened }, learned: {} }, version: 2 }));
    }
  }, SECOND);

  const ready = () => page.getByRole("button", { name: "Send message" }).waitFor({ timeout: 10_000 });
  const words = (text) => content(page).getByText(text);
  const switchTo = async (from, to) => {
    await page.locator("form").getByRole("button", { name: from.name }).click();
    await page.getByRole("menuitem", { name: to.name }).click();
  };
  let jobs = 0;
  /** Acts, then returns [model, result] of each record that left because of it, and checks that each belongs to a job of its own. */
  const recordsOf = async (what, act) => {
    await skipMinute(page);
    const before = sent.length;
    await act();
    await page.waitForTimeout(QUIET_MS);
    const records = sent.slice(before);
    for (const record of records) {
      assert.deepEqual(runRecordSchema.parse(record), record);
      assert.equal(implausible(record), null, `${what}: the server would refuse the record`);
    }
    jobs += records.length;
    assert.equal(await jobsSent(page), jobs, `${what}: the model did ${await jobsSent(page)} jobs in all, and ${jobs} records left`);
    const summary = records.map((record) => [record.modelId, record.outcome.result]);
    evidence.note(what, summary);
    return summary;
  };
  const askAndHold = async (text) => {
    await steerModel(page, "hold");
    await send(page, text);
    await words("one").last().waitFor();
  };

  await page.goto("/");
  await openFromSidebar(page, chat);
  await page.locator("textarea").waitFor();

  assert.deepEqual(await recordsOf("a finished reply", async () => {
    await send(page, "Question A");
    await words("one two three").waitFor();
    await ready();
  }), [[first.id, WORKED]]);

  assert.deepEqual(await recordsOf("switching model mid-reply", async () => {
    await askAndHold("Question B");
    await switchTo(first, SECOND);
    await ready();
    await steerModel(page, "release");
  }), [[first.id, STOPPED]]);
  assert.equal(await words("one").count(), 1, "half of the replaced model's reply stayed in the chat");

  assert.deepEqual(await recordsOf("the next message", async () => {
    await send(page, "Question C");
    await words("one two three").nth(1).waitFor();
    await ready();
  }), [[SECOND.id, WORKED]]);

  assert.deepEqual(await recordsOf("Stop mid-reply", async () => {
    await askAndHold("Question D");
    await page.getByRole("button", { name: "Stop generating" }).click();
    await ready();
    await steerModel(page, "release");
  }), [[SECOND.id, STOPPED]]);

  assert.deepEqual(await recordsOf("Regenerate", async () => {
    await page.getByRole("button", { name: "Regenerate reply" }).last().click();
    await words("one two three").nth(2).waitFor();
    await ready();
  }), [[SECOND.id, WORKED]]);

  assert.deepEqual(await recordsOf("a reply that fails", async () => {
    await steerModel(page, "play", "fails");
    await send(page, "Question E");
    await page.getByText("Reply failed").waitFor();
    await ready();
    // It lies over the composer, and stays while the pointer is on it.
    await page.mouse.move(640, 100);
    await page.getByText("Reply failed").waitFor({ state: "detached" });
  }), [[SECOND.id, "failed"]]);
  assert.deepEqual(await recordsOf("sending again", async () => {
    await steerModel(page, "play", "works");
    await send(page, "Question F");
    await words("one two three").nth(3).waitFor();
    await ready();
  }), [[SECOND.id, WORKED]]);

  assert.deepEqual(await recordsOf("a token that was missing", async () => {
    await switchTo(SECOND, router);
    await send(page, "Question G");
    await page.getByRole("dialog", { name: "Providers" }).waitFor();
    await page.keyboard.press("Escape");
  }), []);
  assert.deepEqual(await recordsOf("an on-device model instead", async () => {
    await switchTo(router, SECOND);
    await send(page, "Question H");
    await words("one two three").nth(4).waitFor();
    await ready();
  }), [[SECOND.id, WORKED]]);
  assert.deepEqual(await recordsOf("the token arriving afterwards", async () => {
    await page.getByRole("button", { name: /^Providers/ }).click();
    const section = page.getByRole("dialog", { name: "Providers" }).locator("section").filter({ has: page.getByRole("heading", { name: "Hugging Face token" }) });
    await section.locator("input").fill("hf_verify");
    await section.getByRole("button", { name: "Save" }).click();
    await page.getByText("Hugging Face token saved").waitFor();
  }), []);

  assert.deepEqual(await recordsOf("leaving the chat mid-reply", async () => {
    await askAndHold("Question I");
    await page.getByRole("link", { name: "New chat" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    await steerModel(page, "release");
  }), [[SECOND.id, WORKED]]);
}
