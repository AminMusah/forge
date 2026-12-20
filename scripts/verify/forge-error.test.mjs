import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { ForgeError, classify } = await importApp("lib/forge-error.ts");

test("classify reads ONNX Runtime's wording into a code and keeps the raw text as detail", () => {
  const raw = "Can't create a session. ERROR_CODE: 1, ERROR_MESSAGE: Provider type for Cast node is not set";
  const failure = classify(new Error(raw), "ort");
  assert.equal(failure.code, "bad-export");
  assert.equal(failure.detail, raw);
  assert.match(failure.message, /bad export/);
  assert.equal(classify(new Error("maxStorageBuffersPerShaderStage exceeded"), "ort").code, "gpu-limits");
});

test("a WASM trap is a runtime-trap whatever it says", () => {
  assert.equal(classify(new WebAssembly.RuntimeError("divide result unrepresentable"), "ort").code, "runtime-trap");
});

test("an unmatched failure stays unknown and shows its own text", () => {
  const failure = classify("No speech was found in that audio.", "ort");
  assert.equal(failure.code, "unknown");
  assert.equal(failure.message, "No speech was found in that audio.");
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
