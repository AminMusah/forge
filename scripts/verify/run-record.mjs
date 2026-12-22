import { z } from "zod";

/** Things people type, or that name them. No string in a record may accept one. */
const TEXT = ["two words", "a\nb", "me@example.com", "C:\\Users\\me\\notes.txt", "https://example.com/a?b=c", "7f9c2ba4-e88f-4d3a-9c21-3b1d5e6f7a80", "x".repeat(200)];

const JSON_OF_NUMBER = new Set(["number", "integer", "boolean", "null"]);

/** Every place `schema` could hold free text or a key nobody named, as `<path>: <problem>`. Empty means none. */
export function freeTextIn(schema) {
  const walk = (node, path) => {
    const options = node.anyOf ?? node.oneOf;
    if (options) return options.flatMap((option) => walk(option, path));
    if (node.enum || "const" in node || JSON_OF_NUMBER.has(node.type)) return [];
    if (node.type === "object") {
      const open = node.additionalProperties === false ? [] : [`${path}: accepts keys the schema doesn't name`];
      return [...open, ...Object.entries(node.properties ?? {}).flatMap(([key, child]) => walk(child, `${path}.${key}`))];
    }
    if (node.type === "string" && node.pattern && node.maxLength) {
      const accepted = TEXT.filter((text) => text.length <= node.maxLength && new RegExp(node.pattern).test(text));
      return accepted.map((text) => `${path}: accepts ${JSON.stringify(text)}`);
    }
    return [`${path}: ${node.type ?? "anything"} without a fixed list, or a pattern and a length cap`];
  };
  // As input: the output side of a schema that strips unknown keys looks the same as one that refuses them.
  return walk(z.toJSONSchema(schema, { io: "input" }), "record");
}

/** Every key in a record, nested ones as `a.b`. */
export function keysOf(value, path = "") {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) => [`${path}${key}`, ...keysOf(child, `${path}${key}.`)]);
}

const COMMON = ["v", "runtime", "transformers", "modelId", "task", "dtype", "device", "gpu", "gpu.vendor", "gpu.architecture", "engine", "os", "origin", "origin.kind", "outcome", "outcome.result"];
const LOADED = ["outcome.load", "outcome.load.source", "outcome.load.ms", "outcome.load.phases", "outcome.load.phases.filesMs", "outcome.load.phases.sessionMs"];
const WORK = ["outcome.work", "outcome.work.kind"];
const GENERATION = ["firstRun", "promptTokens", "newTokens", "ttftMs", "prefillTokensPerSecond", "decodeTokensPerSecond"].map((key) => `outcome.work.${key}`);
const INFERENCE = ["outcome.work.firstRun", "outcome.work.inferenceMs"];

/** The only keys a record may have, spelled out here so that a new one has to be added on purpose. */
export const ALLOWED_KEYS = new Set([
  ...COMMON,
  "dtype.encoder_model",
  "dtype.decoder_model_merged",
  "origin.workload",
  ...LOADED,
  ...WORK,
  ...GENERATION,
  ...INFERENCE,
  "outcome.phase",
  "outcome.code",
]);

/** The exact keys of a record of real use on a one-dtype model, given its outcome. */
export function expectedKeys({ gpu, outcome }) {
  const common = gpu ? COMMON : COMMON.filter((key) => !key.startsWith("gpu."));
  if (outcome.result === "stopped") return common;
  if (outcome.result === "failed") return [...common, "outcome.phase", "outcome.code"];
  const load = outcome.load.source === "memory" ? LOADED.slice(0, 2) : outcome.load.phases ? LOADED : LOADED.slice(0, 4);
  return [...common, ...load, ...WORK, ...{ load: [], generation: GENERATION, inference: INFERENCE }[outcome.work.kind]];
}

const BASE = { v: 1, runtime: "browser", transformers: "4.2.0", device: "webgpu", gpu: { vendor: "intel", architecture: "gen-12lp" }, engine: "blink", os: "windows", origin: { kind: "use" } };
const recordOf = (model, usualWork, { load = { source: "memory" }, work = {}, ...fields }) => ({
  ...BASE,
  ...model,
  outcome: { result: "worked", load, work: work.kind && work.kind !== usualWork.kind ? work : { ...usualWork, ...work } },
  ...fields,
});

/** A record: a warm reply of the curated chat model, or what `fields` changes. */
export const chatRun = (fields = {}) =>
  recordOf(
    { modelId: "onnx-community/Qwen2.5-0.5B-Instruct", task: "text-generation", dtype: "q4" },
    { kind: "generation", firstRun: false, promptTokens: 533, newTokens: 96, ttftMs: 5700, prefillTokensPerSecond: 94.2, decodeTokensPerSecond: 11.4 },
    fields
  );

/** The same for a warm SegFormer playground run. */
export const playgroundRun = (fields = {}) =>
  recordOf(
    { modelId: "Xenova/segformer-b0-finetuned-ade-512-512", task: "image-segmentation", dtype: "q8" },
    { kind: "inference", firstRun: false, inferenceMs: 271.4 },
    fields
  );
