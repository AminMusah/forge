import assert from "node:assert/strict";

import { STREAM_CHAT, countWhileStreaming, fakeChatRoute, gate, installRenderCounter, openFromSidebar, seedChats, send } from "../budgets.mjs";

export const id = "perf.code-block-renders";
export const feature = "perf";
export const layer = "ci";
export const mode = "local";
export const guards = ["6401e46005376ccbd643dbf44b8da3e3011e1843"];
export const files = [
  "components/chat/markdown.tsx",
  "components/chat/code-block.tsx",
  "components/chat/message-list.tsx",
  "components/chat/chat-view.tsx",
  "hooks/use-conversation.ts",
  "lib/conversation.ts",
  "scripts/verify/budgets.mjs",
  "package.json",
];
export const asserts = "A finished code block stays the same element, and renders at most 3 times, while 200 more tokens of the reply stream in below it";
export const timeoutMs = 240_000;

const BUDGET = 3;
const REPLY = ["```js\nconst answer = 42;\n```\n\n", ...Array.from({ length: 200 }, (_, i) => `t${i} `)];

export async function run({ page, context, evidence, stub }) {
  const { opened, release } = gate();
  const chat = { ...STREAM_CHAT, modelId: "verify-fixtures/hub-chat-model" };
  await installRenderCounter(context);
  await seedChats(context, [chat]);
  const fake = await fakeChatRoute(stub, { tokens: REPLY, delayMs: 20, opened });
  try {
    await page.goto("/");
    await openFromSidebar(page, chat);
    await send(page, "Write some code");
    const copy = page.getByRole("button", { name: "Copy code" });
    await copy.waitFor({ timeout: 120_000 });
    await copy.evaluate((button) => {
      window.__verifyBlock = button;
      window.__verifyRebuilds = 0;
      new MutationObserver(() => {
        const current = document.querySelector('button[aria-label="Copy code"]');
        if (!current || current === window.__verifyBlock) return;
        window.__verifyBlock = current;
        window.__verifyRebuilds++;
      }).observe(document.body, { childList: true, subtree: true });
    });
    const counts = await countWhileStreaming(page, { regions: {}, release, last: "t199" });
    const rebuilds = await page.evaluate(() => window.__verifyRebuilds);
    await evidence.screenshot("streamed");
    evidence.note("codeBlockRebuilds", rebuilds);
    evidence.note("reply", counts.reply);
    const renders = counts.reply.components.CodeBlock ?? 0;

    assert.ok(rebuilds === 0, `the finished code block was thrown away and rebuilt ${rebuilds} times while the reply rendered ${counts.reply.renders} times`);
    assert.ok(renders <= BUDGET, `the finished code block rendered ${renders} times while the rest of the reply streamed; the budget is ${BUDGET}`);
  } finally {
    fake.close();
  }
}
