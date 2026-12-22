import assert from "node:assert/strict";

import { openBrowserChat, send } from "../chat.mjs";
import { askWorker, endedJob, recordWorker } from "../worker-traffic.mjs";

export const id = "chat.tokens-are-measured";
export const feature = "chat";
export const layer = "gpu";
export const mode = "hosted";
export const guards = [];
export const files = [
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "hooks/use-model-perf-store.ts",
  "components/chat/model-chip.tsx",
  "scripts/verify/chat.mjs",
  "scripts/verify/worker-traffic.mjs",
  "package.json",
];
export const asserts =
  "A reply's token counts match the model's own tokenizer applied to the prompt and the reply; a run told to produce exactly 128 tokens reports 128; time to first token and the decode rate match when the page saw the text arrive; the composer shows that decode rate";
export const timeoutMs = 10 * 60_000;

const LOAD = { timeout: 5 * 60_000 };
const EXACT = 128;
const TOLERANCE_MS = 250;
const HELD_TOKENS = 4;

/** The model's tokenizer in Node, so the counts it gives owe nothing to the worker. */
async function tokenizerFor(modelId) {
  const { AutoTokenizer } = await import("@huggingface/transformers");
  const tokenizer = await AutoTokenizer.from_pretrained(modelId);
  return {
    prompt: (messages) => tokenizer.apply_chat_template(messages, { add_generation_prompt: true, return_tensor: false, return_dict: false }).length,
    reply: (text) => tokenizer.encode(text, { add_special_tokens: false }).length,
  };
}

export async function run({ page, context, evidence }) {
  await recordWorker(context);
  const model = await openBrowserChat(page);
  const count = await tokenizerFor(model.id);

  const question = "Give me three tips for growing tomatoes, with the numbers 1024 and 65536 in them.";
  await send(page, question);
  const reply = await endedJob(page, 0, LOAD);
  assert.equal(reply.error, undefined, `the reply failed: ${reply.error}`);
  const natural = reply.stats;
  const retokenized = count.reply(reply.text);
  evidence.note("sampled reply", { ...natural, retokenized, texts: reply.texts });
  assert.equal(natural.device, "webgpu");
  assert.equal(natural.dtype, model.dtype ?? "q4");
  assert.notEqual(natural.load.source, "memory", "the first message found the model already loaded");
  assert.equal(natural.firstRun, true);
  assert.equal(natural.promptTokens, count.prompt([{ role: "user", content: question }]), "prompt tokens");
  // The reply ends with an end-of-sequence id that shows no text, and sampled ids can spell a word another way than the tokenizer would.
  assert.ok(
    Math.abs(natural.newTokens - (retokenized + 1)) <= 1 + natural.newTokens * 0.02,
    `the worker counted ${natural.newTokens} new tokens; the tokenizer reads ${retokenized} in the reply`
  );

  const rate = page.getByText(/tok\/s$/);
  assert.match(await rate.innerText(), new RegExp(`${Math.round(natural.decodeTokensPerSecond)} tok/s$`), "the composer shows another rate");
  await evidence.screenshot("rate");

  const paragraph = "The lighthouse keeper climbed the stairs, lit the lamp, and wrote 17 lines in his journal about the storm. ";
  const messages = [{ role: "user", content: `${paragraph.repeat(20)}Continue the story.` }];
  const texts = new Set();
  for (const label of ["exact run 1", "exact run 2"]) {
    const job = await askWorker(page, { type: "generate", spec: reply.spec, messages, exactNewTokens: EXACT }, LOAD);
    assert.equal(job.error, undefined, `${label} failed: ${job.error}`);
    const { stats } = job;
    const decodeMs = ((stats.newTokens - 1) / stats.decodeTokensPerSecond) * 1000;
    const seenMs = job.endedAt - job.sentAt;
    const seenFirstTextMs = job.firstTextAt - job.sentAt;
    evidence.note(label, { ...stats, decodeMs, seenMs, seenFirstTextMs, texts: job.texts });
    texts.add(job.text);

    assert.equal(stats.newTokens, EXACT, `${label}: new tokens`);
    assert.equal(stats.promptTokens, count.prompt(messages), `${label}: prompt tokens`);
    assert.deepEqual(stats.load, { source: "memory" });
    assert.equal(stats.firstRun, false);
    const unexplained = seenMs - (stats.ttftMs + decodeMs);
    assert.ok(Math.abs(unexplained) <= TOLERANCE_MS, `${label}: the page waited ${seenMs} ms, the stats explain all but ${unexplained} ms`);
    // The streamer holds text back until a word is complete, so the first text trails the first id by a few tokens.
    const held = seenFirstTextMs - stats.ttftMs;
    assert.ok(
      held >= -TOLERANCE_MS && held <= HELD_TOKENS * (decodeMs / (EXACT - 1)) + TOLERANCE_MS,
      `${label}: the first text arrived ${held} ms after the reported first token`
    );
    const prefillMs = (stats.promptTokens / stats.prefillTokensPerSecond) * 1000;
    assert.ok(prefillMs <= stats.ttftMs, `${label}: prefill took longer than the time to first token it is part of`);
  }
  assert.equal(texts.size, 1, "two exact runs of one prompt wrote different replies, so they didn't do the same work");
}
