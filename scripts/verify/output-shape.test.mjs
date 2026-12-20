import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { array, checkShape, nullable, number, object, renderShape, rule, string, typed } = await importApp("lib/output-shape.ts");
const { canRun, hfTasks, openLabel, playgroundContract, taskSpec } = await importApp("lib/tasks.ts");
const { buildCodegenPrompt } = await importApp("lib/playground/codegen-prompt.ts");
const { weightFiles } = await importApp("lib/model-cache.ts");

const playgroundTasks = hfTasks.filter((task) => taskSpec(task).surface === "playground");

const ranked = rule(array(object({ label: string(), score: number() })), "highest score first", (v) =>
  v.every((x, i) => i === 0 || v[i - 1].score >= x.score)
);

test("a rule's words are the prompt's prose and the check's message", () => {
  assert.equal(renderShape(ranked), "Array<{ label: string; score: number }> /* highest score first */");
  assert.deepEqual(checkShape(ranked, [{ label: "a", score: 0.1 }, { label: "b", score: 0.9 }]), ["output: highest score first"]);
  assert.deepEqual(checkShape(ranked, [{ label: "a", score: 0.9, extra: true }]), []);
});

test("problems name the path and what was there instead", () => {
  assert.deepEqual(checkShape(ranked, { label: "a" }), ["output: expected an array, got object"]);
  assert.deepEqual(checkShape(ranked, [{ label: "a", score: "high" }]), ["output[0].score: expected number, got string"]);
  assert.deepEqual(checkShape(number(), Number.NaN), ["output: expected number, got number"]);
});

test("typed arrays match by tag, so ones from another realm still count", () => {
  const mask = object({ data: typed("Uint8ClampedArray") });
  assert.deepEqual(checkShape(mask, { data: new Uint8ClampedArray(4) }), []);
  assert.deepEqual(checkShape(mask, { data: new Uint8Array(4) }), ["output.data: expected Uint8ClampedArray, got Uint8Array"]);
  assert.deepEqual(checkShape(mask, { data: [1, 2] }), ["output.data: expected Uint8ClampedArray, got an array"]);
});

test("nullable accepts null and renders as a union", () => {
  assert.equal(renderShape(nullable(number())), "number | null");
  assert.deepEqual(checkShape(nullable(number()), null), []);
  assert.deepEqual(checkShape(nullable(number()), "x"), ["output: expected number | null, got string"]);
});

test("the codegen prompt describes each playground's output with its Shape", () => {
  assert.equal(playgroundTasks.length, 21);
  for (const task of playgroundTasks) {
    const contract = playgroundContract(task);
    const { system } = buildCodegenPrompt(task, contract, "");
    assert.ok(system.includes(`OUTPUT (what forge.run resolves to, as a TypeScript type): ${renderShape(contract.shape)}\n`), task);
  }
});

test("background removal's Shape rejects the bare image 12d5aab re-wrapped, and adaptOutput re-wraps it", () => {
  const { shape, adaptOutput } = playgroundContract("background-removal");
  const cutout = { data: new Uint8ClampedArray(2 * 2 * 4), width: 2, height: 2, channels: 4 };
  assert.deepEqual(checkShape(shape, cutout), ["output: expected an array, got object"]);
  assert.deepEqual(checkShape(shape, adaptOutput(cutout)), []);
  assert.deepEqual(checkShape(shape, adaptOutput([cutout])), []);
});

test("ASR output joins chunks and drops Whisper's caption tags", () => {
  const { shape, adaptOutput } = playgroundContract("automatic-speech-recognition");
  assert.deepEqual(adaptOutput({ text: " Hello [BLANK_AUDIO] world " }), { text: "Hello world" });
  assert.deepEqual(adaptOutput([{ text: "one" }, { text: "(music) two" }]), { text: "one two" });
  assert.deepEqual(checkShape(shape, adaptOutput({ text: "x" })), []);
});

test("ASR downloads the unquantized encoder and the planned decoder; other tasks one graph", () => {
  assert.deepEqual(weightFiles("automatic-speech-recognition", "q4"), ["onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx"]);
  assert.deepEqual(weightFiles("object-detection", "q8"), ["onnx/model_quantized.onnx"]);
  assert.deepEqual(weightFiles("text-generation", "fp32"), ["onnx/model.onnx"]);
});

test("canRun says why a model can't open, and a playground needs a browser model", () => {
  assert.deepEqual(canRun({ task: "image-text-to-text", runtime: "browser" }), { ok: false, reason: "This task isn't supported yet" });
  assert.deepEqual(canRun({ task: "object-detection", runtime: "server" }), { ok: false, reason: "This task only runs on browser (WebGPU) models" });
  assert.deepEqual(canRun({ task: "object-detection", runtime: "browser" }), { ok: true });
  assert.deepEqual(canRun({ task: "text-generation", runtime: "server" }), { ok: true });
  assert.deepEqual(
    ["text-generation", "automatic-speech-recognition", "object-detection"].map(openLabel),
    ["Use in chat", "Transcribe", "Use in playground"]
  );
});
