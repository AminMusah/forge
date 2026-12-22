import assert from "node:assert/strict";

import { STREAM_CHAT, content, openFromSidebar, saveChatProvider, seedChats, send } from "../budgets.mjs";

export const id = "chat.follow-up-keeps-its-file";
export const feature = "chat";
export const layer = "ci";
export const mode = "local";
export const guards = ["113cd8cbe3b851ebf94ad8785baeca73a358c597"];
export const files = [
  "hooks/use-conversation.ts",
  "hooks/use-chat-store.ts",
  "lib/conversation.ts",
  "lib/attachments.ts",
  "components/chat/chat-input.tsx",
  "components/chat/message-list.tsx",
  "scripts/verify/budgets.mjs",
];
export const asserts =
  "A file attached to a later message of a chat reaches the model as text, while the chat keeps showing the file's name and what the user typed, not the file's contents";
export const timeoutMs = 120_000;

const FILE = { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("the secret word is heliotrope") };

export async function run({ page, context, evidence, fakeOpenAI }) {
  const fake = await fakeOpenAI({ tokens: ["done"] });
  await seedChats(context, [STREAM_CHAT]);
  await saveChatProvider(page, fake.baseURL);
  await openFromSidebar(page, STREAM_CHAT);

  await send(page, "Hello");
  await page.getByRole("button", { name: "Regenerate reply" }).waitFor({ timeout: 60_000 });
  await page.locator('input[type="file"]').setInputFiles(FILE);
  await page.getByRole("button", { name: `Remove ${FILE.name}` }).waitFor();
  await send(page, "What is the word?");
  await content(page).getByText("done").nth(1).waitFor({ timeout: 60_000 });
  await evidence.screenshot("answered");
  const text = await content(page).innerText();
  evidence.note("chat", text);

  const sent = JSON.stringify(fake.requests.at(-1).body.messages);
  if (!sent.includes("heliotrope")) throw new Error("the model never got the file's text, so the check proves nothing");
  assert.ok(!text.includes("heliotrope"), "the chat shows the file's contents as if the user had typed them");
  assert.ok(text.includes(FILE.name), "the chat no longer shows which file was attached");
}
