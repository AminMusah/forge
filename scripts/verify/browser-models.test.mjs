import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { loadSpecFor, probeHubModel } = await importApp("lib/browser-models/index.ts");

const whisper = { model_type: "whisper", architectures: ["WhisperForConditionalGeneration"] };
const detr = { model_type: "detr", architectures: ["DetrForObjectDetection"] };

test("loadSpecFor applies the task's dtype plan, the model's own dtype, then an explicit pick", () => {
  const asr = loadSpecFor({ id: "onnx-community/whisper-base", task: "automatic-speech-recognition" });
  assert.deepEqual(asr.dtype, { encoder_model: "fp32", decoder_model_merged: "q4" });
  assert.equal(asr.device, "webgpu");
  assert.equal(loadSpecFor({ id: "x/seg", task: "image-segmentation", dtype: "q8" }).dtype, "q8");
  assert.equal(loadSpecFor({ id: "x/seg", task: "image-segmentation", dtype: "q8" }, "fp16").dtype, "fp16");
  assert.equal(loadSpecFor({ id: "x/chat", task: "text-generation" }).dtype, "q4");
});

test("probeHubModel offers a dtype only when every graph its sessions load is in the repo", async () => {
  const both = await probeHubModel("automatic-speech-recognition", {
    id: "onnx-community/whisper-base",
    siblings: ["config.json", "onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx", "onnx/decoder_model_merged.onnx"],
    config: whisper,
  });
  assert.deepEqual(both, { ok: true, dtypes: ["q4", "fp32"], dtype: "q4" });

  const decoderOnly = await probeHubModel("automatic-speech-recognition", {
    id: "x/whisper",
    siblings: ["onnx/decoder_model_merged_q4.onnx"],
    config: whisper,
  });
  assert.deepEqual(decoderOnly, { ok: false, reason: "no-graphs-for-task" });

  const quantized = await probeHubModel("object-detection", {
    id: "Xenova/detr-resnet-50",
    siblings: ["onnx/model_quantized.onnx", "onnx/model_fp16.onnx"],
    config: detr,
  });
  assert.deepEqual(quantized, { ok: true, dtypes: ["q8", "fp16"], dtype: "q8" });
});

test("probeHubModel rejects a repo transformers.js can't build before anyone downloads it", async () => {
  const at = (config, siblings = ["onnx/model_q4.onnx"]) => probeHubModel("object-detection", { id: "x/y", siblings, config });
  assert.deepEqual(await at(undefined), { ok: false, reason: "no-config" });
  assert.deepEqual(await at({ architectures: ["Foo"] }), { ok: false, reason: "no-config" });
  assert.deepEqual(await at({ model_type: "not-a-real-architecture" }), { ok: false, reason: "unsupported-architecture" });
  // A root model.onnx is the generic ONNX Runtime layout; transformers.js reads onnx/.
  assert.deepEqual(await at(detr, ["model.onnx"]), { ok: false, reason: "no-graphs-for-task" });
});

test("speech is asked for with nothing an English-only Whisper refuses", async () => {
  const { playgroundContract } = await importApp("lib/tasks.ts");
  const options = Object.keys(playgroundContract("automatic-speech-recognition").runDefaults);
  assert.deepEqual(options.filter((name) => ["task", "language"].includes(name)), []);
});
