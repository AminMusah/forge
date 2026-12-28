import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { MANIFEST, PAGE, forgeFiles, repoName } = await importApp("lib/sharing/repo.ts");

test("any name becomes one Hugging Face takes", () => {
  const names = {
    "Fruit Sorter v2": "Fruit-Sorter-v2",
    "café crème": "cafe-creme",
    "a -- b..c": "a-b.c",
    "../../etc": "etc",
    "-.model.-": "model",
    "model.git": "model",
    "水果": "",
    [`${"x".repeat(95)}--y`]: "x".repeat(95),
  };
  for (const [name, expected] of Object.entries(names)) assert.equal(repoName(name), expected, name);
});

const cardOf = async (task, licence) => forgeFiles({ repo: "someone/fruit", model: { task, dtype: "q8" }, licence }).get("README.md").text();

test("the card names a licence and a task only where Hugging Face has the word", async () => {
  assert.match(await cardOf("image-classification", "mit"), /license: mit\n[^]*pipeline_tag: image-classification\n/);
  assert.match(await cardOf("background-removal", "mit"), /pipeline_tag: image-segmentation\n/);
  assert.doesNotMatch(await cardOf("text2text-generation", "none"), /license|pipeline_tag/);
});

test("the card links to the shared model", async () => {
  assert.match(await cardOf("image-classification", "mit"), /\]\(https:\/\/modelplayground\.dev\/m\/someone\/fruit\)/);
});

test("a chat model has no page", () => {
  const files = (page) => [...forgeFiles({ repo: "someone/fruit", model: { task: "text-generation", dtype: "q4" }, licence: "mit", page }).keys()];
  assert.deepEqual(files(undefined), [MANIFEST, "README.md"]);
  assert.deepEqual(files("code"), [MANIFEST, "README.md", PAGE]);
});
