import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { PIECE_TOKENS, forget, readInPieces } = await importApp("lib/browser-models/prompt-pieces.ts");
const { transformers } = await importApp("lib/browser-models/runtime.ts");
const { Tensor } = await transformers();

const PLAIN = ["input_ids", "attention_mask", "past_key_values.0.key", "past_key_values.0.value"];
const prompt = (length) => ({ input_ids: new Tensor("int64", BigInt64Array.from({ length }, (_, i) => BigInt(i)), [1, length]) });

/** A model whose cache holds the ids it has read, and which records every call and every tensor it is done with. */
function reader({ inputNames = PLAIN, failsAt } = {}) {
  const calls = [];
  const freed = [];
  const model = async ({ input_ids, attention_mask, past_key_values }) => {
    if (calls.length === failsAt) throw new Error("the GPU went away");
    const before = past_key_values?.["past_key_values.0.key"]?.ids ?? [];
    const ids = [...before, ...Array.from(input_ids.data, Number)];
    calls.push({ given: input_ids.dims[1], attended: attention_mask.dims[1], remembered: before.length });
    const n = calls.length;
    const part = (name) => Object.assign(new Tensor("float32", new Float32Array(ids.length), [1, 1, ids.length, 1]), { ids, dispose: () => freed.push(`${name}${n}`) });
    const [key, value] = [part("key"), part("value")];
    for (const tensor of [key, value]) Object.defineProperty(tensor, "location", { value: "gpu-buffer" });
    return { logits: null, "present.0.key": key, "present.0.value": value };
  };
  return { model: Object.assign(model, { sessions: { model: { inputNames } } }), calls, freed };
}
const going = () => false;

test("a long prompt is read in order, in pieces, up to its last one", async () => {
  const { model, calls, freed } = reader();
  const cache = await readInPieces(model, prompt(2 * PIECE_TOKENS + 10), going);
  assert.deepEqual(calls, [
    { given: PIECE_TOKENS, attended: PIECE_TOKENS, remembered: 0 },
    { given: PIECE_TOKENS, attended: 2 * PIECE_TOKENS, remembered: PIECE_TOKENS },
  ]);
  assert.deepEqual(cache["past_key_values.0.key"].ids, Array.from({ length: 2 * PIECE_TOKENS }, (_, i) => i));
  assert.equal(cache.get_seq_length(), 2 * PIECE_TOKENS);
  assert.deepEqual(freed, ["key1", "value1"], "the first piece's memory is still held");
  await forget(cache);
  assert.deepEqual(freed, ["key1", "value1", "key2", "value2"]);
});

test("generate() always has at least one token left to read", async () => {
  const { model, calls } = reader();
  await readInPieces(model, prompt(2 * PIECE_TOKENS), going);
  assert.deepEqual(calls.map(({ given }) => given), [PIECE_TOKENS]);
});

test("a short prompt, and a model that remembers in another way, are left whole", async () => {
  for (const [length, inputNames] of [
    [PIECE_TOKENS, PLAIN],
    [900, ["input_ids"]],
    [900, [...PLAIN, "past_conv.0"]],
    [900, [...PLAIN, "past_key_values.0.encoder.key"]],
  ]) {
    const { model, calls } = reader({ inputNames });
    assert.equal(await readInPieces(model, prompt(length), going), null);
    assert.deepEqual(calls, []);
  }
});

test("a stopped reply reads no further piece", async () => {
  const { model, calls } = reader();
  const cache = await readInPieces(model, prompt(900), () => calls.length === 2);
  assert.equal(calls.length, 2);
  assert.equal(cache.get_seq_length(), 2 * PIECE_TOKENS);
});

test("a piece that fails frees what was read, and its own error comes out", async () => {
  const { model, freed } = reader({ failsAt: 1 });
  await assert.rejects(readInPieces(model, prompt(900), going), /the GPU went away/);
  assert.deepEqual(freed, ["key1", "value1"]);
  await forget({ dispose: () => Promise.reject(new Error("device lost")) });
});
