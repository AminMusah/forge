import assert from "node:assert/strict";

import { dictate, openBrowserChat, send, stop, tokenCount, transcript } from "../chat.mjs";

export const id = "chat.stop-settles";
export const feature = "chat";
export const layer = "gpu";
export const mode = "hosted";
export const guards = ["d25cffa3da9fdb8399aa636037868814ad8e1dfd", "c700494c0dd65a5628377417570bb4047742fbd3"];
export const files = [
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "lib/conversation.ts",
  "lib/dictation.ts",
  "hooks/use-dictation.ts",
  "hooks/use-conversation.ts",
  "components/chat/chat-input.tsx",
  "components/chat/chat-view.tsx",
  "scripts/verify/chat.mjs",
  "package.json",
];
export const asserts =
  "Stop on the on-device chat model while it loads means the model stops at its first token once loaded, and Stop mid-reply gives Send back within 2 s with no further tokens; stopping dictation always ends transcribing, even after the microphone went away";
export const timeoutMs = 20 * 60_000;

const SETTLE_MS = 2_000;
const LOAD_MS = 5 * 60_000;
const QUIET_MS = 4_000;

async function assertNothingAfter(page, evidence, label, since) {
  const before = await transcript(page);
  await page.waitForTimeout(QUIET_MS);
  const late = await tokenCount(page, { since });
  evidence.note(`${label}: worker tokens after`, late);
  assert.ok(late === 0, `${label}: the model kept generating after Stop (${late} more tokens from the worker)`);
  assert.equal(await transcript(page), before, `${label}: the reply kept growing after Stop`);
}

export async function run({ page, evidence }) {
  const model = await openBrowserChat(page);

  await send(page, "Write a long story about a lighthouse keeper.");
  const loading = await stop(page, LOAD_MS);
  evidence.note("stop while loading: ms until Send", loading.settledMs);
  assert.notEqual(loading.settledMs, null, `stop while ${model.id} loads: the composer still offered Stop after ${LOAD_MS / 60_000} min`);
  await evidence.screenshot("stopped-while-loading");

  await send(page, "Count from one to two hundred in words.");
  const streamed = await page
    .waitForFunction(() => window.__verifyTokens.filter((t) => t.id === window.__verifyJobs[1]).length >= 10, null, { timeout: LOAD_MS })
    .then(() => true, () => false);
  assert.ok(streamed, `${model.id} never streamed a reply`);
  // Jobs run in order, so by now the stopped one has finished with the worker. Older commits
  // ran the stopping criteria only after its first step, which emits one token.
  const leaked = await tokenCount(page, { job: 0, since: loading.stoppedAt });
  evidence.note("stop while loading: worker tokens after", leaked);
  assert.ok(leaked <= 1, `stop while loading: the model kept generating after Stop (${leaked} more tokens from the worker)`);
  const midReply = await stop(page, SETTLE_MS);
  evidence.note("stop mid-reply: ms until Send", midReply.settledMs);
  await evidence.screenshot("stopped-mid-reply");
  assert.notEqual(midReply.settledMs, null, `stop mid-reply: the composer still offered Stop ${SETTLE_MS} ms after it was pressed`);
  await assertNothingAfter(page, evidence, "stop mid-reply", midReply.stoppedAt + SETTLE_MS);

  const spoken = await dictate(page, { micGone: false });
  evidence.note("dictation", spoken.text);
  assert.ok(spoken.settled, "stopping dictation left the composer transcribing");
  assert.match(spoken.text, /\w/, "Whisper returned no text for the fixture recording");

  await page.locator("textarea").fill("");
  const micGone = await dictate(page, { micGone: true });
  evidence.note("dictation after the microphone went away", micGone.settled ? `settled: "${micGone.text}"` : "still transcribing");
  await evidence.screenshot("dictation-mic-gone");
  assert.ok(micGone.settled, "stopping dictation after the microphone went away left the composer transcribing");
}
