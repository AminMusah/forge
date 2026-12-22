import assert from "node:assert/strict";

import { STREAM_CHAT, content, gate, openFromSidebar, saveChatProvider, seedChats, send } from "../budgets.mjs";

export const id = "chat.reply-streams";
export const feature = "chat";
export const layer = "ci";
export const mode = "local";
export const guards = ["0a37a740a01c00891cac2849aed172f9c87e15e7"];
export const files = [
  "hooks/use-conversation.ts",
  "lib/conversation.ts",
  "lib/transport-kind.ts",
  "lib/local-chat-transport.ts",
  "components/chat/model-chip.tsx",
  "components/chat/chat-view.tsx",
  "scripts/verify/budgets.mjs",
  "package.json",
];
export const asserts =
  "The first words of a reply show while the rest is still being written, in a chat opened from the sidebar, in one opened by its URL, and in one just switched to another model";
export const timeoutMs = 240_000;

const FIRST_WORDS_MS = 10_000;

export async function run({ page, context, evidence, fakeOpenAI }) {
  const fromSidebar = { ...STREAM_CHAT, id: "verify-sidebar", title: "Verify sidebar" };
  const byURL = { ...STREAM_CHAT, id: "verify-url", title: "Verify url" };
  const switched = { ...STREAM_CHAT, id: "verify-switched", title: "Verify switched", modelId: "verify-fixtures/hub-chat-model" };
  const { opened, release } = gate();
  const fake = await fakeOpenAI({ tokens: 20, gate: opened });
  await seedChats(context, [fromSidebar, byURL, switched]);
  await saveChatProvider(page, fake.baseURL);

  const shows = {};
  const sendAndLook = async (name) => {
    await send(page, "Say something");
    shows[name] = await content(page)
      .getByText("t0")
      .waitFor({ timeout: FIRST_WORDS_MS })
      .then(() => true, () => false);
    await evidence.screenshot(name.replaceAll(" ", "-"));
  };

  await openFromSidebar(page, fromSidebar);
  await sendAndLook("opened from the sidebar");

  await openFromSidebar(page, switched);
  await content(page).getByRole("button", { name: /Qwen|fake-model/ }).click();
  await page.getByRole("menuitem", { name: /fake-model/ }).click();
  await sendAndLook("switched to another model");

  await page.goto(`/c/${byURL.id}`);
  await page.waitForLoadState("networkidle");
  await sendAndLook("opened by its URL");

  const answered = fake.requests.filter((r) => r.body?.stream).length;
  release();
  evidence.note("firstWordsShow", shows);
  evidence.note("streamingRequests", answered);
  if (answered !== 3) throw new Error(`the endpoint got ${answered} streaming requests, expected one per chat`);

  const frozen = Object.entries(shows).filter(([, shown]) => !shown).map(([name]) => name);
  assert.deepEqual(frozen, [], `the endpoint had sent the first words, but the reply showed none of them until it ended, in a chat ${frozen.join(" and in one ")}`);
}
