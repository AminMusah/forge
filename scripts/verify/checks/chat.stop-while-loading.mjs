import assert from "node:assert/strict";

import { jobEnded, openBrowserChat, send, stop, tokenCount } from "../chat.mjs";

export const id = "chat.stop-while-loading";
export const feature = "chat";
export const layer = "gpu";
export const mode = "hosted";
export const guards = ["a9c461faf04b947224214f47057465373562d2eb"];
export const files = [
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "lib/conversation.ts",
  "hooks/use-conversation.ts",
  "components/chat/chat-input.tsx",
  "scripts/verify/chat.mjs",
];
export const asserts =
  "Pressing Stop while the on-device chat model is still loading gives Send back within 2 s; a message sent while that load is still finishing gets its reply, and the stopped one never produces a token";
export const timeoutMs = 10 * 60_000;

const SETTLE_MS = 2_000;
const LOAD_MS = 5 * 60_000;

export async function run({ page, evidence }) {
  const model = await openBrowserChat(page);
  await send(page, "Write a long story about a lighthouse keeper.");
  const loading = await stop(page, SETTLE_MS);
  evidence.note("ms until Send", loading.settledMs);
  await evidence.screenshot("stopped-while-loading");
  assert.notEqual(loading.settledMs, null, `stop while ${model.id} loads: the composer still offered Stop ${SETTLE_MS} ms after it was pressed`);

  await send(page, "Say hello in one short sentence.");
  assert.equal(await jobEnded(page, 0), false, "the second message was sent after the load had finished, so this run proved nothing");
  const finished = await page
    .getByRole("button", { name: "Send message" })
    .waitFor({ timeout: LOAD_MS })
    .then(() => true, () => false);
  await evidence.screenshot("second-reply");
  evidence.note("tokens", { stopped: await tokenCount(page, { job: 0 }), second: await tokenCount(page, { job: 1 }) });
  assert.ok(finished, `the message sent while ${model.id} was still loading never finished`);
  assert.ok((await tokenCount(page, { job: 1 })) > 0, `the message sent while ${model.id} was still loading got no reply`);
  assert.equal(await tokenCount(page, { job: 0 }), 0, "the model generated tokens for the message stopped while it loaded");
}
