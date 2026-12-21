import assert from "node:assert/strict";

import { openBrowserChat, send, stop } from "../chat.mjs";

export const id = "chat.stop-while-loading";
export const feature = "chat";
export const layer = "gpu";
export const mode = "hosted";
export const guards = [];
export const gating = false;
export const files = [
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "lib/conversation.ts",
  "hooks/use-conversation.ts",
  "components/chat/chat-input.tsx",
  "scripts/verify/chat.mjs",
];
export const asserts =
  "Pressing Stop while the on-device chat model is still loading gives Send back within 2 s, instead of after the load finishes";
export const timeoutMs = 10 * 60_000;

const SETTLE_MS = 2_000;

export async function run({ page, evidence }) {
  const model = await openBrowserChat(page);
  await send(page, "Write a long story about a lighthouse keeper.");
  const loading = await stop(page, SETTLE_MS);
  evidence.note("ms until Send", loading.settledMs);
  await evidence.screenshot("stopped-while-loading");
  assert.notEqual(loading.settledMs, null, `stop while ${model.id} loads: the composer still offered Stop ${SETTLE_MS} ms after it was pressed`);
}
