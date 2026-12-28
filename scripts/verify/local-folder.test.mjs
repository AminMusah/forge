import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { readFolder, versionsFor } = await importApp("lib/browser-models/index.ts");

const VIT = { model_type: "vit", architectures: ["ViTForImageClassification"] };
const BERT = { model_type: "bert", architectures: ["BertForSequenceClassification"] };
const json = (value) => JSON.stringify(value);
/** The files as a folder picker gives them, all inside `my-model/`. */
const folder = (files) =>
  Object.entries(files).map(([path, body]) => Object.defineProperty(new File([body], path.split("/").at(-1)), "webkitRelativePath", { value: `my-model/${path}` }));
const vit = (graphs, config = VIT) => ({ "config.json": json(config), "preprocessor_config.json": "{}", ...graphs });
const read = async (files) => {
  const answer = await readFolder(folder(files));
  assert.ok(answer.ok, answer.why);
  return answer.folder;
};
const versions = async (files, task) => versionsFor(task, await read(files));
const why = async (files, task) => {
  const answer = await readFolder(folder(files));
  if (!answer.ok) return answer.why;
  const checked = await versionsFor(task ?? answer.folder.suggested, answer.folder);
  assert.ok(!checked.ok, "the folder was accepted");
  return checked.why;
};

test("a Hub layout and the exporter's layout read the same, and only one version's files are kept", async () => {
  const hub = vit({ "onnx/model.onnx": "x".repeat(400), "onnx/model_q4.onnx": "x".repeat(100), "model.safetensors": "x".repeat(900), "README.md": "hi", ".git/config.json": "{}" });
  const read1 = await read(hub);
  assert.deepEqual([read1.name, read1.suggested], ["my-model", "image-classification"]);
  const { versions: found } = await versions(hub, "image-classification");
  assert.deepEqual(found.map((v) => v.dtype), ["q4", "fp32"], "smallest first");
  assert.deepEqual([...found[0].files.keys()].sort(), ["config.json", "onnx/model_q4.onnx", "preprocessor_config.json"]);
  assert.equal(found[0].bytes, [...found[0].files.values()].reduce((sum, { size }) => sum + size, 0));

  const { versions: exported } = await versions(vit({ "model.onnx": "x" }), "image-classification");
  assert.deepEqual([...exported[0].files.keys()].sort(), ["config.json", "onnx/model.onnx", "preprocessor_config.json"]);
});

test("a folder above the model, and one graph with a name of its own, are understood", async () => {
  const deep = Object.fromEntries(Object.entries(vit({ "fruit-v3.onnx": "x" })).map(([path, body]) => [`export/${path}`, body]));
  const found = await versions(deep, "image-classification");
  assert.deepEqual([...found.versions[0].files.keys()].sort(), ["config.json", "onnx/model.onnx", "preprocessor_config.json"]);
  assert.equal((await read(deep)).name, "export");
});

test("weights beside a graph are kept, and config.json is told about them", async () => {
  const { versions: [version] } = await versions(vit({ "model.onnx": "x", "model.onnx_data": "yy", "model.onnx_data_1": "zz" }), "image-classification");
  assert.deepEqual([...version.files.keys()].filter((path) => path.startsWith("onnx/")).sort(), ["onnx/model.onnx", "onnx/model.onnx_data", "onnx/model.onnx_data_1"]);
  const config = JSON.parse(await version.files.get("config.json").text());
  assert.deepEqual(config["transformers.js_config"].use_external_data_format, { "model.onnx": 2 });
  assert.equal(config.model_type, "vit");
});

test("the suggested task comes from the class name, and from the settings files when that fits two tasks", async () => {
  const suggested = async (config, settings) => (await read({ "config.json": json(config), "model.onnx": "x", ...Object.fromEntries(settings.map((f) => [f, "{}"])) })).suggested;
  const text = ["tokenizer.json", "tokenizer_config.json"];
  assert.equal(await suggested(BERT, text), "text-classification");
  assert.equal(await suggested({ model_type: "wav2vec2", architectures: ["Wav2Vec2ForSequenceClassification"] }, ["preprocessor_config.json"]), "audio-classification");
  assert.equal(await suggested({ model_type: "whisper", architectures: ["WhisperForConditionalGeneration"] }, [...text, "preprocessor_config.json"]), "automatic-speech-recognition");
  assert.equal(await suggested({ model_type: "llama", architectures: ["LlamaForCausalLM"] }, text), "text-generation");
  assert.equal(await suggested({ model_type: "gpt2", architectures: ["GPT2LMHeadModel"] }, text), "text-generation");
  assert.equal(await suggested({ model_type: "owlvit", architectures: ["OwlViTForObjectDetection"] }, [...text, "preprocessor_config.json"]), "zero-shot-object-detection");
  assert.equal(await suggested({ model_type: "vit" }, []), null);
});

test("a folder that can't work says what is wrong with it", async () => {
  assert.match(await why({ "a.txt": "" }), /no \.onnx file/);
  assert.match(await why({ "config.json": "{}", "model.safetensors": "x" }), /PyTorch model/);
  assert.match(await why({ "saved_model.pb": "x" }), /TensorFlow model/);
  assert.match(await why({ "model.onnx": "x" }), /no config\.json/);
  assert.match(await why({ "model.onnx": "x", "config.json": "{oops" }), /can't be read/);
  assert.match(await why({ "model.onnx": "x", "config.json": "null" }), /can't be read/);
  assert.match(await why({ "model.onnx": "x", "config.json": json(VIT) }), /no preprocessor_config\.json/);
  assert.match(await why({ "model.onnx": "x", "config.json": json(BERT) }), /no tokenizer\.json and tokenizer_config\.json/);
  assert.match(await why(vit({ "model.onnx": "x" }, { architectures: ["ViTForImageClassification"] })), /no model_type/);
  assert.match(await why(vit({ "model.onnx": "x" }, { ...VIT, model_type: "my-own" })), /can't run this kind of model yet: "my-own"/);
  assert.match(await why(vit({ "a.onnx": "x", "b.onnx": "x" })), /needs model\.onnx, and this folder has a\.onnx and b\.onnx/);
  assert.match(await why(vit({ "model.onnx": "x", "model.onnx.data": "x" })), /keeps its weights in model\.onnx\.data/);
  assert.match(await why(vit({ "fruit.onnx": "x", "fruit.onnx.data": "x" })), /single \.onnx file/);
  assert.match(await why(vit({ "model.onnx": "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1" })), /git lfs pull/);
});
