import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { importApp } from "./harness.mjs";
import { bytes, modelProto, str, valueInfo } from "./trap.mjs";

const { node, constant } = await importApp("lib/browser-models/onnx-bytes.ts");
const { readBareClassifier, bareVersion } = await importApp("lib/browser-models/bare-graph.ts");
// transformers.js brings the runtime the browser's one is built from.
const ort = createRequire(createRequire(import.meta.url).resolve("@huggingface/transformers"))("onnxruntime-node");

const FLOAT = 1;
const UINT8 = 2;
const input = (name, dims, type = FLOAT) => bytes(11, valueInfo(name, type, dims));
const output = (name, dims, type = FLOAT) => bytes(12, valueInfo(name, type, dims));
const file = (...parts) => new File([modelProto([...parts.flat(), ...str(2, "someone's graph")], 0)], "fruit-v3.onnx");
const RGB = [0.8, 0.2, 0.4];
const near = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  expected.forEach((want, i) => assert.ok(Math.abs(actual[i] - want) < 1e-4, `${actual} is not ${expected}`));
};
const softmax = (xs) => xs.map((x) => Math.exp(x) / xs.reduce((sum, y) => sum + Math.exp(y), 0));

const read = async (graph) => {
  const answer = await readBareClassifier(graph);
  assert.ok(answer.ok, answer.why);
  return answer.classifier;
};
/** What transformers.js gets for a plain 4 x 6 picture, before its softmax. */
async function logits(classifier) {
  const { files } = bareVersion(classifier, { labels: ["a", "b", "c"], width: 6, height: 4, scaling: "zero-to-one" });
  const session = await ort.InferenceSession.create(new Uint8Array(await files.get("onnx/model.onnx").arrayBuffer()));
  assert.deepEqual([session.inputNames, session.outputNames], [["pixel_values"], ["logits"]]);
  const pixels = Float32Array.from({ length: 3 * 4 * 6 }, (_, i) => RGB[Math.floor(i / 24)]);
  const { logits } = await session.run({ pixel_values: new ort.Tensor("float32", pixels, [1, 3, 4, 6]) });
  assert.deepEqual([logits.type, logits.dims.length, logits.dims[0]], ["float32", 2, 1]);
  return [...logits.data];
}
const means = (from, to) => [...node("GlobalAveragePool", [from], "pooled"), ...node("Flatten", ["pooled"], to)];

test("a colour classifier under any names gives its own scores", async () => {
  const classifier = await read(file(means("x", "y"), input("x", ["n", 3, "h", "w"]), output("y", ["n", 3])));
  assert.deepEqual([classifier.name, classifier.labels, classifier.height, classifier.width], ["fruit-v3", 3, null, null]);
  near(await logits(classifier), RGB);
});

test("names transformers.js uses itself, and scores with sizes of 1 after them, work too", async () => {
  const pool = node("GlobalAveragePool", ["pixel_values"], "logits");
  const classifier = await read(file(pool, input("pixel_values", [1, 3, 4, 6]), output("logits", [1, 3, 1, 1])));
  assert.deepEqual([classifier.height, classifier.width], [4, 6]);
  near(await logits(classifier), RGB);
});

test("a Keras graph gets its pictures with the channels last", async () => {
  const graph = file(node("Transpose", ["x"], "first", { name: "perm", ints: [0, 3, 1, 2] }), means("first", "y"), input("x", [1, 4, 6, 3]), output("y", [1, 3]));
  const classifier = await read(graph);
  assert.deepEqual([classifier.height, classifier.width], [4, 6]);
  near(await logits(classifier), RGB);
});

test("a graph that ends in softmax isn't softened twice", async () => {
  const classifier = await read(file(means("x", "raw"), node("Softmax", ["raw"], "y"), input("x", [1, 3, 4, 6]), output("y", [1, 3])));
  near(softmax(await logits(classifier)), softmax(RGB));
});

test("a yes-or-no graph with one number gives two labels", async () => {
  const grey = 0.299 * RGB[0] + 0.587 * RGB[1] + 0.114 * RGB[2];
  const yes = 1 / (1 + Math.exp(-grey));
  const raw = await read(file(means("x", "logits"), input("x", [1, 1, 4, 6]), output("logits", [1, 1])));
  assert.equal(raw.labels, 2);
  near(softmax(await logits(raw)), [1 - yes, yes]);
  const sure = await read(file(means("x", "raw"), node("Sigmoid", ["raw"], "y"), input("x", [1, 1, 4, 6]), output("y", [1, 1])));
  near(softmax(await logits(sure)), [1 - yes, yes]);
});

test("a graph that takes whole numbers gets them, and weights listed as inputs are not pictures", async () => {
  const whole = file(node("Cast", ["x"], "f", { name: "to", int: FLOAT }), means("f", "y"), input("x", [1, 3, 4, 6], UINT8), output("y", [1, 3]));
  near(await logits(await read(whole)), [0, 0, 0]);
  const weighted = file(node("Mul", ["x", "w"], "m"), means("m", "y"), constant("w", [1], [2]), input("w", [1]), input("x", [1, 3, 4, 6]), output("y", [1, 3]));
  near(await logits(await read(weighted)), RGB.map((c) => c * 2));
});

test("its weights stay where they are, and the settings say what the user said", async () => {
  const classifier = await read(file(means("x", "y"), input("x", ["n", 3, "h", "w"]), output("y", ["n", 3])));
  const { files, dtype } = bareVersion(classifier, { labels: ["ripe", "raw", "rotten"], width: 6, height: 4, scaling: "imagenet" });
  assert.equal(dtype, "fp32");
  assert.deepEqual(JSON.parse(await files.get("config.json").text()).id2label, { 0: "ripe", 1: "raw", 2: "rotten" });
  const preprocessor = JSON.parse(await files.get("preprocessor_config.json").text());
  assert.deepEqual([preprocessor.size, preprocessor.do_normalize, preprocessor.image_mean], [{ height: 4, width: 6 }, true, [0.485, 0.456, 0.406]]);
});

test("a file that isn't one picture in, one list of scores out says so", async () => {
  const why = async (graph) => {
    const answer = await readBareClassifier(graph);
    assert.ok(!answer.ok, "the file was accepted");
    return answer.why;
  };
  const x = input("x", [1, 3, 4, 6]);
  const y = output("y", [1, 3]);
  assert.match(await why(new File(["x"], "model.pt")), /isn't an \.onnx file/);
  assert.match(await why(new File(["hello, this is no model"], "a.onnx")), /can't be read as an ONNX model/);
  assert.match(await why(new File([], "a.onnx")), /can't be read as an ONNX model/);
  const whole = file(means("x", "y"), x, y);
  assert.match(await why(new File([whole.slice(0, whole.size - 40)], "a.onnx")), /can't be read as an ONNX model/);
  assert.match(await why(file(means("x", "y"), input("x", [1, 128]), y)), /doesn't take a picture/);
  assert.match(await why(file(means("x", "y"), x, input("z", [1]), y)), /takes 2 inputs/);
  assert.match(await why(file(means("x", "y"), x, y, output("pooled", [1, 3, 1, 1]))), /gives 2 outputs/);
  assert.match(await why(file(means("x", "y"), x, output("y", [1, 84, 8400]))), /doesn't give one list of scores/);
  assert.match(await why(file(means("x", "y"), input("x", [1, 4, 8, 8]), y)), /4 colour channels/);
  assert.match(await why(file(means("x", "y"), input("x", [8, 3, 4, 6]), y)), /8 pictures at a time/);
  const outside = bytes(5, [...str(8, "w"), 14 << 3, 1]);
  assert.match(await why(file(means("x", "y"), outside, x, y)), /weights in a second file/);
});
