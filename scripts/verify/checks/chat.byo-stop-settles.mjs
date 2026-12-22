import assert from "node:assert/strict";

import { STREAM_CHAT, content, openFromSidebar, saveChatProvider, seedChats, send } from "../budgets.mjs";

export const id = "chat.byo-stop-settles";
export const feature = "chat";
export const layer = "ci";
export const mode = "local";
export const guards = [];
export const files = [
  "lib/local-chat-transport.ts",
  "lib/deployment/client.ts",
  "lib/conversation.ts",
  "hooks/use-conversation.ts",
  "components/chat/chat-input.tsx",
  "components/chat/chat-view.tsx",
  "components/modals/providers-modal.tsx",
  "scripts/verify/budgets.mjs",
];
export const asserts =
  "Pressing Stop mid-reply on the user's own local endpoint returns the composer to Send within 2 s, aborts the request to the endpoint and the reply stops growing";

const SETTLE_MS = 2_000;
const QUIET_MS = 3_000;

export async function run({ page, context, evidence, fakeOpenAI }) {
  const fake = await fakeOpenAI({ tokens: 400, delayMs: 50 });
  await seedChats(context, [STREAM_CHAT]);
  await saveChatProvider(page, fake.baseURL);
  // Not by URL: that way the reply shows nothing until it ends (chat.reply-streams), so one that kept growing would go unseen.
  await openFromSidebar(page, STREAM_CHAT);
  await send(page, "Stream until I stop you.");
  await page.getByRole("button", { name: "Stop generating" }).waitFor({ timeout: 10_000 });
  await content(page).getByText("t10").waitFor({ timeout: 30_000 });

  await page.getByRole("button", { name: "Stop generating" }).click();
  const stoppedAt = Date.now();
  const settled = await page
    .getByRole("button", { name: "Send message" })
    .waitFor({ timeout: SETTLE_MS })
    .then(() => Date.now() - stoppedAt, () => null);
  const streamed = fake.requests.find((r) => r.url.endsWith("/chat/completions") && r.body?.stream);
  while (streamed && !streamed.aborted && Date.now() - stoppedAt < SETTLE_MS) await page.waitForTimeout(100);
  const before = await content(page).innerText();
  await page.waitForTimeout(QUIET_MS);
  const after = await content(page).innerText();
  await evidence.screenshot("stopped");
  evidence.note("ms to Send", settled);
  evidence.note("endpoint request aborted", streamed?.aborted ?? "no streaming request");
  evidence.note("reply at stop", before.slice(-80));

  assert.ok(streamed, "the chat never streamed from the local endpoint");
  assert.notEqual(settled, null, `the composer still offered Stop ${SETTLE_MS} ms after it was pressed`);
  assert.ok(streamed.aborted, "Stop did not abort the request to the endpoint, so it keeps generating");
  assert.equal(after, before, "the reply kept growing after Stop");
}
