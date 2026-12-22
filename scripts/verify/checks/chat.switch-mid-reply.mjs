import assert from "node:assert/strict";

import { STREAM_CHAT, content, fakeChatRoute, gate, openFromSidebar, saveChatProvider, seedChats, send } from "../budgets.mjs";

export const id = "chat.switch-mid-reply";
export const feature = "chat";
export const layer = "ci";
export const mode = "local";
export const guards = ["0a37a740a01c00891cac2849aed172f9c87e15e7"];
export const files = [
  "hooks/use-conversation.ts",
  "hooks/use-chat-store.ts",
  "lib/conversation.ts",
  "lib/transport-kind.ts",
  "lib/local-chat-transport.ts",
  "components/chat/model-chip.tsx",
  "components/chat/chat-view.tsx",
  "scripts/verify/budgets.mjs",
  "package.json",
];
export const asserts =
  "Switching model while a reply streams stops that reply and drops its half, keeps the question once, and sends the next message to the new model with the whole conversation; Stop, Regenerate and a reload then work on it";
export const timeoutMs = 240_000;

const SETTLE_MS = 5_000;
const LATE_WRITE_MS = 1_000;

const texts = (messages) => messages.map((m) => `${m.role}: ${m.parts?.map((p) => p.text ?? "").join("") ?? m.content}`);

export async function run({ page, context, evidence, fakeOpenAI, stub }) {
  const held = gate();
  const local = await fakeOpenAI({ tokens: 20, gate: held.opened });
  const { opened, release } = gate();
  const router = await fakeChatRoute(stub, { tokens: ["r0 ", "r1 ", "r2 "], delayMs: 0, opened });
  const reply = (text) => content(page).getByText(text);
  const stored = () =>
    page.evaluate((id) => JSON.parse(localStorage.getItem("forge-chats")).state.chats.find((c) => c.id === id).messages, STREAM_CHAT.id);

  try {
    await seedChats(context, [STREAM_CHAT]);
    await saveChatProvider(page, local.baseURL);
    await openFromSidebar(page, STREAM_CHAT);
    await send(page, "First question");
    await reply("t0").waitFor({ timeout: 60_000 });

    await content(page).getByRole("button", { name: /fake-model/ }).click();
    await page.getByRole("menuitem", { name: /gpt.oss.120b/i }).click();
    await page.getByRole("button", { name: "Send message" }).waitFor({ timeout: SETTLE_MS });
    await page.waitForTimeout(LATE_WRITE_MS);
    await evidence.screenshot("switched");
    const streamed = local.requests.find((r) => r.body?.stream);
    assert.ok(streamed.aborted, "the replaced model kept generating after the switch");
    assert.equal(await reply("t0").count(), 0, "half of the replaced model's reply stayed in the chat");
    assert.equal(await reply("First question").count(), 1, "the question was not shown exactly once after the switch");

    await send(page, "Second question");
    const shown = await reply("r0").waitFor({ timeout: SETTLE_MS }).then(() => true, () => false);
    await evidence.screenshot("streaming");
    assert.ok(shown, "the new model had sent its first words, but the chat showed none of them");
    const conversation = ["user: First question", "user: Second question"];
    assert.equal(router.requests.length, 1, "one message was not sent exactly once");
    assert.equal(router.requests[0].modelId, "openai/gpt-oss-120b");
    assert.deepEqual(texts(router.requests[0].messages), conversation, "the new model did not get the conversation as it reads on screen");

    await page.getByRole("button", { name: "Stop generating" }).click();
    await page.getByRole("button", { name: "Send message" }).waitFor({ timeout: SETTLE_MS });
    assert.equal(await reply("r0").count(), 1, "Stop dropped the words that had arrived");

    release();
    await page.getByRole("button", { name: "Regenerate reply" }).click();
    await reply("r2").waitFor({ timeout: SETTLE_MS });
    await page.getByRole("button", { name: "Send message" }).waitFor({ timeout: SETTLE_MS });
    assert.equal(router.requests.length, 2, "Regenerate did not send exactly one request");
    assert.deepEqual(texts(router.requests[1].messages), conversation, "Regenerate sent a different conversation");

    await page.reload();
    await reply("r2").waitFor({ timeout: 60_000 });
    const after = texts(await stored()).map((line) => line.trim());
    evidence.note("stored after reload", after);
    assert.deepEqual(after, [...conversation, "assistant: r0 r1 r2"], "a reload does not show the conversation once, in order");
  } finally {
    router.close();
  }
}
