import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { importApp } from "./harness.mjs";

/** The browser's Cache Storage, as far as Forge uses it. `room` is how many bytes it takes before it is full. */
class FakeCache {
  entries = new Map();
  room = Infinity;
  async put(url, response) {
    const body = await response.arrayBuffer();
    if (body.byteLength > this.room) throw new DOMException("full", "QuotaExceededError");
    this.room -= body.byteLength;
    this.entries.set(url, { body, headers: response.headers });
  }
  async match(key) {
    const hit = this.entries.get(key.url ?? key);
    return hit && new Response(hit.body, { headers: hit.headers });
  }
  keys = async () => [...this.entries.keys()].map((url) => ({ url }));
  delete = async (key) => this.entries.delete(key.url);
}

let cache;
let estimate;
globalThis.caches = { open: async () => cache };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "", vendor: "", storage: { estimate: async () => estimate, persist: async () => false } } });
beforeEach(() => {
  cache = new FakeCache();
  estimate = { quota: 1e9, usage: 0 };
});

const { dropOldCopies, isLocalModel, listDownloads, loadSpecFor, removeDownload, saveLocalFiles } = await importApp("lib/browser-models/index.ts");
const { transformers } = await importApp("lib/browser-models/runtime.ts");

const signal = new AbortController().signal;
const files = (weights = 1000) => new Map([["config.json", new Blob(["{}"])], ["onnx/model.onnx", new Blob([new Uint8Array(weights)])]]);
const hubFile = "https://huggingface.co/org/model/resolve/main/config.json";

test("a saved model lists under its own id, with its size, beside downloaded ones", async () => {
  await cache.put(hubFile, new Response("abc", { headers: { "content-length": "3" } }));
  const shares = [];
  const { modelId, filesId } = await saveLocalFiles(files(), { signal, onProgress: (share) => shares.push(share) });
  assert.ok(isLocalModel(modelId) && !isLocalModel("org/model"));
  assert.deepEqual(await listDownloads(), [{ modelId, bytes: 1002 }, { modelId: "org/model", bytes: 3 }]);
  assert.equal(shares.at(-1), 1);
  assert.deepEqual(shares, [...shares].sort((a, b) => a - b));
  const spec = loadSpecFor({ id: modelId, filesId, task: "image-classification" });
  assert.deepEqual([spec.modelId, spec.filesId], [modelId, filesId]);
  assert.equal(loadSpecFor({ id: "org/model", task: "image-classification" }).filesId, "org/model");
});

test("a new copy replaces the old one only once it is dropped, and removing the model removes every copy", async () => {
  const first = await saveLocalFiles(files(1000), { signal });
  await new Promise((resolve) => setTimeout(resolve, 2));
  const second = await saveLocalFiles(files(2000), { signal, modelId: first.modelId });
  assert.equal(second.modelId, first.modelId);
  assert.notEqual(second.filesId, first.filesId);
  assert.deepEqual(await listDownloads(), [{ modelId: first.modelId, bytes: 3004 }]);
  await dropOldCopies(second);
  assert.deepEqual(await listDownloads(), [{ modelId: first.modelId, bytes: 2002 }]);
  await saveLocalFiles(files(), { signal, modelId: first.modelId });
  await removeDownload(first.modelId);
  assert.deepEqual(await listDownloads(), []);
});

test("a save that doesn't fit, or is stopped, leaves nothing behind", async () => {
  estimate = { quota: 100, usage: 0 };
  await assert.rejects(saveLocalFiles(files(), { signal }), { code: "no-space" });
  // The estimate is only that: the browser can still refuse.
  estimate = { quota: 1e9, usage: 0 };
  cache.room = 500;
  await assert.rejects(saveLocalFiles(files(), { signal }), { code: "no-space" });
  assert.equal(cache.entries.size, 0);
  cache.room = Infinity;
  const owner = new AbortController();
  await assert.rejects(saveLocalFiles(files(), { signal: owner.signal, onProgress: (share) => share === 1 && owner.abort() }), { name: "AbortError" });
  assert.equal(cache.entries.size, 0);
});

test("the library never asks the Hub for a file of a local model", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => (asked.push(String(url)), new Response("ok")));
  const { env } = await transformers();
  const { modelId, filesId } = await saveLocalFiles(files(), { signal });
  for (const id of [modelId, filesId]) {
    assert.equal((await env.fetch(`https://huggingface.co/${id}/resolve/main/generation_config.json`)).status, 404);
  }
  assert.deepEqual(asked, []);
});
