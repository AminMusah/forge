import assert from "node:assert/strict";

import { STREAM_CHAT, content, countWhileStreaming, gate, installRenderCounter, openFromSidebar, saveChatProvider, seedChats, send } from "../budgets.mjs";

export const id = "perf.sidebar-renders";
export const feature = "perf";
export const layer = "ci";
export const mode = "local";
export const guards = ["82a1469fbca6867539cbf5d3af11bef929ea5f01"];
export const files = [
  "components/sidebar/**",
  "components/ui/sidebar.tsx",
  "app/layout.tsx",
  "hooks/use-chat-store.ts",
  "hooks/use-conversation.ts",
  "lib/conversation.ts",
  "lib/local-chat-transport.ts",
  "scripts/verify/budgets.mjs",
];
export const asserts = "While a reply streams 200 tokens, the sidebar's recent chats render at most 3 times and change the DOM at most 3 times";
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
  // The first message names the chat, so its row has its new title before counting starts.
  await page.getByRole("link", { name: "Stream to me" }).waitFor();
  const recents = page.getByText("Recents", { exact: true }).locator("xpath=..");
  const { sidebar, reply } = await countWhileStreaming(page, { regions: { sidebar: recents }, release, last: "t199" });
  await evidence.screenshot("streamed");
  evidence.note("sidebar", sidebar);
  evidence.note("replyRenders", reply.renders);

  assert.ok(
    sidebar.renders <= BUDGET,
    `the sidebar's recent chats rendered ${sidebar.renders} times while the reply rendered ${reply.renders} times; the budget is ${BUDGET}. Rendered: ${JSON.stringify(sidebar.components)}`
  );
  assert.ok(sidebar.mutations <= BUDGET, `the sidebar's recent chats changed the DOM ${sidebar.mutations} times while a reply streamed; the budget is ${BUDGET}`);
}
