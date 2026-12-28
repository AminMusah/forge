import { setTimeout as sleep } from "node:timers/promises";

import { FIXTURE_INPUTS, openPlayground, playgroundChat, runInPlayground } from "./playground.mjs";

/**
 * A Hub model the user opened that traps ONNX Runtime's WASM module when it runs.
 * Its repo is stubbed at the Hub boundary: an image-segmentation config and a
 * graph that divides INT64_MIN by a -1 computed at run time. ORT only guards
 * against a zero divisor, so wasm's i64.div_s traps ("divide result
 * unrepresentable", a WebAssembly.RuntimeError), on any machine and any GPU.
 */
export const TRAP_MODEL = {
  id: "verify-fixtures/segformer-runtime-trap",
  name: "Runtime Trap Segmenter",
  description: "A Hub model the user opened that traps ONNX Runtime",
  task: "image-segmentation",
  runtime: "browser",
  dtype: "q8",
};

const varint = (value) => {
  let n = BigInt(value);
  const out = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
  return out;
};
const int = (field, value) => [...varint(field << 3), ...varint(value)];
export const bytes = (field, value) => [...varint((field << 3) | 2), ...varint(value.length), ...value];
export const str = (field, value) => bytes(field, [...Buffer.from(value)]);
export const node = (inputs, outputs, op) => bytes(1, [...inputs.flatMap((i) => str(1, i)), ...outputs.flatMap((o) => str(2, o)), ...str(3, outputs[0]), ...str(4, op)]);
export const valueInfo = (name, elemType, dims) =>
  [...str(1, name), ...bytes(2, bytes(1, [...int(1, elemType), ...bytes(2, dims.flatMap((d) => bytes(1, typeof d === "string" ? str(2, d) : int(1, d))))]))];

/** ONNX ModelProto (opset 17) holding `graph`. */
export function modelProto(graph, padding) {
  const model = Buffer.from([...int(1, 8), ...str(2, "forge-verify"), ...bytes(7, graph), ...bytes(8, [...str(1, ""), ...int(2, 17)])]);
  // ModelProto.doc_string: bytes ONNX Runtime reads and ignores.
  return padding ? Buffer.concat([model, Buffer.from([...varint((6 << 3) | 2), ...varint(padding)]), Buffer.alloc(padding, "x")]) : model;
}

export const FLOAT = 1;
const INT64 = 7;
export const PIXELS = bytes(11, valueInfo("pixel_values", FLOAT, ["batch", 3, "height", "width"]));

/** pixel_values -> logits that traps when it runs. */
function trapGraph(padding) {
  const int64Min = Buffer.alloc(8);
  int64Min.writeBigInt64LE(-(2n ** 63n));
  const graph = [
    ...node(["pixel_values"], ["shape"], "Shape"),
    ...node(["shape", "shape"], ["ones"], "Div"),
    ...node(["shape", "shape"], ["zeros"], "Sub"),
    ...node(["zeros", "ones"], ["minus_ones"], "Sub"),
    ...node(["int64_min", "minus_ones"], ["logits"], "Div"),
    ...str(2, "runtime-trap"),
    ...bytes(5, [...str(8, "int64_min"), ...int(1, 1), ...int(2, INT64), ...bytes(9, [...int64Min])]),
    ...PIXELS,
    ...bytes(12, valueInfo("logits", INT64, [4])),
  ];
  return modelProto(graph, padding);
}

/** The trap model's files. `padding` bytes are added to the graph; `externalData` makes transformers.js also load its .onnx_data. */
export function trapRepoFiles({ externalData = false, padding = 0 } = {}) {
  return {
    "config.json": JSON.stringify({
      architectures: ["SegformerForSemanticSegmentation"],
      model_type: "segformer",
      id2label: { 0: "wall" },
      label2id: { wall: 0 },
      ...(externalData && { "transformers.js_config": { use_external_data_format: true } }),
    }),
    "preprocessor_config.json": JSON.stringify({
      image_processor_type: "SegformerFeatureExtractor",
      do_normalize: true,
      do_rescale: true,
      do_resize: true,
      image_mean: [0.485, 0.456, 0.406],
      image_std: [0.229, 0.224, 0.225],
      rescale_factor: 1 / 255,
      size: { height: 64, width: 64 },
    }),
    "onnx/model_quantized.onnx": trapGraph(padding),
  };
}

/**
 * Serves `files` in place of a Hub repo, to the page and to the model worker, with
 * the size answers the Hub gives a Range request. A file in `hold` starts
 * downloading only when released, and one in `delayMs` that long after each request.
 */
export async function stubHubRepo(stub, modelId, files, { hold = [], delayMs = {} } = {}) {
  const gates = Object.fromEntries(
    hold.map((file) => {
      const gate = {};
      gate.released = new Promise((resolve) => (gate.release = resolve));
      gate.requested = new Promise((resolve) => (gate.request = resolve));
      return [file, gate];
    })
  );
  const prefix = `https://huggingface.co/${modelId}/resolve/main/`;
  await stub(new RegExp(`^https://huggingface\\.co/${modelId}/`), async (route) => {
    const url = route.request().url().split("?")[0];
    const file = url.startsWith(prefix) ? url.slice(prefix.length) : "";
    const body = files[file];
    if (body === undefined) return route.fulfill({ status: 404, body: "Entry not found" });
    const size = Buffer.byteLength(body);
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "content-range, content-length" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (route.request().headers().range) {
      return route.fulfill({ status: 206, body: Buffer.from(body).subarray(0, 1), headers: { ...headers, "content-range": `bytes 0-0/${size}` } });
    }
    gates[file]?.request();
    await gates[file]?.released;
    if (delayMs[file]) await sleep(delayMs[file]);
    return route.fulfill({ status: 200, body, headers: { ...headers, "content-length": String(size) } });
  });
  return { requested: (file) => gates[file].requested, release: (file) => gates[file].release() };
}

/**
 * A stubbed Hub model that runs: each colour channel is one class's score, so every pixel gets a label.
 * It has its own id because the gpu layer's warm profile caches both models' files by URL.
 */
export const CHANNEL_MODEL = { ...TRAP_MODEL, id: "verify-fixtures/segformer-channels", name: "Channel Segmenter", description: "A Hub model the user opened" };

/** `op` replaces the graph's one operator, and ONNX Runtime names it when it can't create the session. */
export function channelRepoFiles({ labels = { 0: "red", 1: "green", 2: "blue" }, op = "Identity" } = {}) {
  const files = trapRepoFiles();
  const graph = [
    ...node(["pixel_values"], ["logits"], op),
    ...str(2, "channel-segmenter"),
    ...PIXELS,
    ...bytes(12, valueInfo("logits", FLOAT, ["batch", 3, "height", "width"])),
  ];
  return { ...files, "config.json": JSON.stringify({ ...JSON.parse(files["config.json"]), id2label: labels }), "onnx/model_quantized.onnx": modelProto(graph, 0) };
}

/** A stubbed Hub model whose session refuses its input when it runs: an ordinary error, not a trap. */
export const REFUSING_MODEL = { ...TRAP_MODEL, id: "verify-fixtures/segformer-refuses-input", name: "Refusing Segmenter" };

/** pixel_values -> logits, through a Reshape into fewer values than any image has. */
export function refusingRepoFiles() {
  const shape = Buffer.alloc(32);
  [1, 3, 7, 7].forEach((size, i) => shape.writeBigInt64LE(BigInt(size), 8 * i));
  const graph = [
    ...node(["pixel_values", "small"], ["logits"], "Reshape"),
    ...str(2, "refusing-segmenter"),
    ...bytes(5, [...str(8, "small"), ...int(1, 4), ...int(2, INT64), ...bytes(9, [...shape])]),
    ...PIXELS,
    ...bytes(12, valueInfo("logits", FLOAT, ["batch", 3, "rows", "columns"])),
  ];
  return { ...trapRepoFiles(), "onnx/model_quantized.onnx": modelProto(graph, 0) };
}

/** A speech model that hears `caption` in every recording, as Whisper hears "[BLANK_AUDIO]" in silence. */
export function captioningRepoFiles(caption) {
  const logits = Buffer.alloc(8);
  logits.writeFloatLE(1, 0);
  const graph = [
    ...node(["heard"], ["logits"], "Identity"),
    ...str(2, "captioner"),
    ...bytes(5, [...str(8, "heard"), ...[1, 1, 2].flatMap((size) => int(1, size)), ...int(2, FLOAT), ...bytes(9, [...logits])]),
    ...bytes(11, valueInfo("input_values", FLOAT, ["batch", "samples"])),
    ...bytes(12, valueInfo("logits", FLOAT, [1, 1, 2])),
  ];
  return {
    "config.json": JSON.stringify({ architectures: ["Wav2Vec2ForCTC"], model_type: "wav2vec2", vocab_size: 2 }),
    "preprocessor_config.json": JSON.stringify({ feature_extractor_type: "Wav2Vec2FeatureExtractor", processor_class: "Wav2Vec2Processor", do_normalize: true, sampling_rate: 16_000 }),
    "tokenizer_config.json": JSON.stringify({ tokenizer_class: "PreTrainedTokenizerFast", unk_token: "<unk>" }),
    "tokenizer.json": JSON.stringify({ version: "1.0", added_tokens: [], normalizer: null, pre_tokenizer: null, post_processor: null, decoder: null, model: { type: "WordLevel", vocab: { [caption]: 0, "<unk>": 1 }, unk_token: "<unk>" } }),
    "onnx/model_quantized.onnx": modelProto(graph, 0),
  };
}

/** Serves the trap model's repo in place of the Hub. */
export const stubTrapRepo = (stub) => stubHubRepo(stub, TRAP_MODEL.id, trapRepoFiles());

export const TRAP_CHAT = playgroundChat(TRAP_MODEL, "trap");
export const CHANNEL_CHAT = playgroundChat(CHANNEL_MODEL, "channels");
export const REFUSING_CHAT = playgroundChat(REFUSING_MODEL, "refusing");

/**
 * Writes v1 stores once: the curated models plus `opened`, one the user opened,
 * and the playground chats. Unlike seedPlaygrounds it does not
 * rewrite them on the next full load, so what the app learns from a run survives a reload.
 */
export async function seedOpenedModel(page, opened, { models, chats }) {
  await page.goto("/");
  await page.evaluate(
    ({ models, chats }) => {
      localStorage.setItem("forge-models", JSON.stringify({ state: { models, selectedModel: models[0] }, version: 1 }));
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
    },
    { models: [...models, opened], chats }
  );
}

export const seedTrapStores = (page, { models, chats = [] }) => seedOpenedModel(page, TRAP_MODEL, { models, chats: [TRAP_CHAT, ...chats] });

/** Drops a Hub repo's files, or one of them, from the browser's model cache. */
export function uncache(page, modelId, file = "") {
  return page.evaluate(async (prefix) => {
    const cache = await caches.open("transformers-cache");
    for (const request of await cache.keys()) if (request.url.startsWith(prefix)) await cache.delete(request);
  }, `https://huggingface.co/${modelId}/resolve/main/${file}`);
}

/** Runs the trap model in its playground and returns the error forge.run rejected with. */
export async function triggerTrap(page) {
  const { error } = await runInPlayground(await openPlayground(page, `/c/${TRAP_CHAT.id}`), FIXTURE_INPUTS[TRAP_MODEL.task]());
  if (!error) throw new Error(`${TRAP_MODEL.id} ran instead of trapping ONNX Runtime`);
  return error;
}
