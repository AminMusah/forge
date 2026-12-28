import assert from "node:assert/strict";

import { openBrowserChat, send } from "../chat.mjs";
import { importApp } from "../harness.mjs";
import { askWorker, endedJob, recordWorker } from "../worker-traffic.mjs";

export const id = "chat.long-prompt-can-stop";
export const feature = "chat";
export const layer = "gpu";
export const mode = "hosted";
export const guards = [];
export const files = ["lib/browser-models/**", "lib/browser-transport.ts", "lib/conversation.ts", "hooks/use-conversation.ts", "scripts/verify/chat.mjs", "scripts/verify/worker-traffic.mjs"];
export const asserts =
  "The on-device model reads a long message in pieces, so that no piece holds the GPU for seconds: Stop while it still reads ends the job before a single token of reply, and a reply to a long message still knows what its first words said";
export const timeoutMs = 10 * 60_000;

const WAIT = { timeout: 5 * 60_000 };
const WORD = "marigold";

export async function run({ page, context, evidence }) {
  const { CHAT_V1 } = await importApp("lib/benchmark/workloads.ts");
  const story = CHAT_V1.prompt;
  await recordWorker(context);
  await openBrowserChat(page);
  await send(page, "Say hello.");
  await endedJob(page, 0, WAIT);
  await page.getByRole("button", { name: "Send message" }).waitFor();

  await send(page, story);
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Stop generating" }).click();
  const stopped = await endedJob(page, 1, WAIT);
  evidence.note("stopped after", Math.round(stopped.endedAt - stopped.sentAt));
  assert.equal(stopped.error, undefined);
  assert.equal(stopped.stats, undefined, "the model read the whole message and began its reply after Stop");

  // Asked for an exact length, the model picks its likeliest words. A chat's reply is sampled, and a small model sometimes guesses.
  const content = `The secret word is "${WORD}". Remember it.\n\n${story}\n\nIgnore the story. What is the secret word? Answer with that word only.`;
  const answered = await askWorker(page, { type: "generate", spec: stopped.spec, messages: [{ role: "user", content }], exactNewTokens: 8 }, WAIT);
  assert.equal(answered.error, undefined);
  evidence.note("reply", { text: answered.text, stats: answered.stats });
  assert.ok(answered.stats.promptTokens > 400, `the message was only ${answered.stats.promptTokens} tokens`);
  assert.match(answered.text.toLowerCase(), new RegExp(WORD), "the reply doesn't know how the message began");
}
