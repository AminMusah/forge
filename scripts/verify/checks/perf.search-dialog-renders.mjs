import assert from "node:assert/strict";

import { STREAM_CHAT, content, countWhileStreaming, gate, installRenderCounter, openFromSidebar, saveChatProvider, seedChats, send } from "../budgets.mjs";

export const id = "perf.search-dialog-renders";
export const feature = "perf";
export const layer = "ci";
export const mode = "local";
export const guards = ["33d31f8fb070579d21964549a74d1a7ecdc1f25c"];
export const files = [
  "components/modals/search-chats-modal.tsx",
  "components/modals/spotlight-dialog.tsx",
  "components/ui/dialog.tsx",
  "hooks/use-chat-store.ts",
  "hooks/use-conversation.ts",
  "lib/conversation.ts",
  "lib/local-chat-transport.ts",
  "scripts/verify/budgets.mjs",
];
export const asserts = "While a reply streams 200 tokens behind it, an open Search chats dialog renders at most 3 times and changes the DOM at most 3 times";
export const timeoutMs = 240_000;

const BUDGET = 3;

export async function run({ page, context, evidence, fakeOpenAI }) {
  const { opened, release } = gate();
  const fake = await fakeOpenAI({ tokens: 200, delayMs: 20, gate: opened });
  await installRenderCounter(context);
  await seedChats(context, [STREAM_CHAT, { ...STREAM_CHAT, id: "verify-other", title: "Verify other" }]);
  await saveChatProvider(page, fake.baseURL);
  await openFromSidebar(page, STREAM_CHAT);

  await send(page, "Stream to me");
  await content(page).getByText("t0").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Search chats" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Verify other" }).waitFor();
  await dialog.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {}))));
  const { search, reply } = await countWhileStreaming(page, { regions: { search: dialog }, release, last: "t199" });
  await evidence.screenshot("streamed");
  evidence.note("search", search);
  evidence.note("replyRenders", reply.renders);

  assert.ok(
    search.renders <= BUDGET,
    `the open search dialog rendered ${search.renders} times while the reply rendered ${reply.renders} times; the budget is ${BUDGET}`
  );
  assert.ok(search.mutations <= BUDGET, `the open search dialog changed the DOM ${search.mutations} times while a reply streamed; the budget is ${BUDGET}`);
}
