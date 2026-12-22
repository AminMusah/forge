import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { ForgeError, classify } = await importApp("lib/forge-error.ts");
const { providerFailure } = await importApp("lib/provider-failure.ts");

test("classify reads ONNX Runtime's wording into a code and keeps the raw text as detail", () => {
  const raw = "Can't create a session. ERROR_CODE: 1, ERROR_MESSAGE: Provider type for Cast node is not set";
  const failure = classify(new Error(raw), "ort");
  assert.equal(failure.code, "bad-export");
  assert.equal(failure.detail, raw);
  assert.match(failure.message, /bad export/);
  assert.equal(classify(new Error("maxStorageBuffersPerShaderStage exceeded"), "ort").code, "gpu-limits");
});

test("a GPU that went away is told apart from a broken model", () => {
  const reset =
    "failed to call OrtRun(). ERROR_CODE: 1, ERROR_MESSAGE: /mnt/vss/_work/1/s/onnxruntime/core/providers/webgpu/buffer_manager.cc:553 auto onnxruntime::webgpu::BufferManager::Download(WGPUBuffer, void *, size_t)::(lambda)::operator()(wgpu::MapAsyncStatus, wgpu::StringView) const status == wgpu::MapAsyncStatus::Success was false. Failed to download data from buffer: Failed to execute 'mapAsync' on 'GPUBuffer': Device was lost before MapAsync completed.";
  const failure = classify(new Error(reset), "ort");
  assert.equal(failure.code, "gpu-lost");
  assert.doesNotMatch(failure.message, /OrtRun|mapAsync/);
});

test("a download cut short is told apart from a broken model in every engine", () => {
  const cut = [
    "Failed to fetch",
    "network error",
    "NetworkError when attempting to fetch resource.",
    "Error in input stream",
    "Load failed",
    'Service unavailable error occurred while trying to load file: "https://huggingface.co/x/y/resolve/main/config.json".',
    'Error (429) occurred while trying to load file: "https://huggingface.co/x/y/resolve/main/config.json".',
  ];
  for (const text of cut) assert.equal(classify(new TypeError(text), "ort").code, "download-failed", text);
  const missing = 'Could not locate file: "https://huggingface.co/x/y/resolve/main/onnx/model_q4.onnx".';
  assert.equal(classify(new Error(missing), "ort").code, "unknown", "a file the repo doesn't have is the model's own");
});

test("a WASM trap is a runtime-trap whatever it says", () => {
  assert.equal(classify(new WebAssembly.RuntimeError("divide result unrepresentable"), "ort").code, "runtime-trap");
});

test("an unmatched failure stays unknown and shows its own text", () => {
  const failure = classify("Something ONNX Runtime never said before.", "ort");
  assert.equal(failure.code, "unknown");
  assert.equal(failure.message, "Something ONNX Runtime never said before.");
});

test("a ForgeError passes through classify unchanged", () => {
  const thrown = new ForgeError("output-contract", "expected an array, got object");
  assert.equal(classify(thrown, "ort"), thrown);
});

test("fromWire trusts only bodies carrying Forge's marker", () => {
  const ours = ForgeError.fromWire(new ForgeError("no-webgpu", "no adapter").toWire(), 500);
  assert.equal(ours.code, "no-webgpu");
  assert.equal(ours.detail, "no adapter");
  assert.equal(ForgeError.fromWire({ error: { message: "Forbidden" } }, 403).code, "edge-rejected");
  assert.equal(ForgeError.fromWire("<html>blocked</html>", 403).detail, "HTTP 403");
  assert.equal(ForgeError.fromWire({ forge: 1, code: "not-a-code", detail: "x" }, 502).code, "edge-rejected");
});

test("a local server's wording becomes a next step", () => {
  assert.equal(classify(new Error('model "llama3" not found, try pulling it first'), "local-endpoint").code, "model-not-installed");
  assert.match(classify(new TypeError("Failed to fetch"), "local-endpoint").message, /Ollama running/);
});

test("a provider failure from the AI SDK reads its status and what the provider's body said", async () => {
  const { APICallError } = await import("ai");
  const failed = (statusCode, responseBody) =>
    new APICallError({ message: "The request was rejected as invalid", url: "https://x", requestBodyValues: {}, statusCode, responseBody });
  const spent = providerFailure(failed(402, JSON.stringify({ error: { message: "You have exceeded your monthly credits" } })));
  assert.equal(spent.code, "allowance-spent");
  assert.equal(spent.message, "You have exceeded your monthly credits");
  assert.equal(providerFailure(failed(429, "<html>slow down</html>")).code, "rate-limited");
  assert.equal(providerFailure(failed(500, "<html>oops</html>")).message, "The request was rejected as invalid");
  assert.equal(providerFailure(new Error("socket hang up")).code, "upstream-failed");
});
