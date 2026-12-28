import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { checkContract, hfTasks } = await importApp("lib/tasks.ts");
const label = checkContract("image-classification");
const speech = checkContract("automatic-speech-recognition");

test("only the tasks with one right answer can be checked", () => {
  assert.deepEqual(hfTasks.filter(checkContract).sort(), ["automatic-speech-recognition", "image-classification", "text-classification"]);
});

test("a label matches however it is typed, by any of its synonyms, and never when it is another label", () => {
  assert.ok(label.matches("POSITIVE", " positive "));
  assert.ok(label.matches("golden_retriever", "Golden Retriever"));
  assert.ok(label.matches("tabby, tabby cat", "tabby cat"));
  assert.ok(label.matches("tabby, tabby cat", "tabby, tabby cat"));
  assert.ok(!label.matches("tabby, tabby cat", "cat"));
  assert.ok(!label.matches("not ripe", "ripe"));
  assert.ok(!label.matches("", ""));
  assert.equal(label.answerOf([{ label: "a", score: 0.9 }, { label: "b", score: 0.1 }]), "a");
  assert.equal(label.answerOf([]), "");
});

test("speech matches on its words, not on case or punctuation", () => {
  assert.ok(speech.matches("Ask not, what your country can do.", "ask not what your country can do"));
  assert.ok(speech.matches("Don't stop", "don’t stop"));
  assert.ok(speech.matches("well-known fact", "well known fact"));
  assert.ok(speech.matches("Où est-il ?", "où est il"));
  assert.ok(!speech.matches("ask what your country can do", "ask not what your country can do"));
  assert.ok(!speech.matches("...", "!"));
});
