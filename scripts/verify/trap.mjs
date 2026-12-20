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
const bytes = (field, value) => [...varint((field << 3) | 2), ...varint(value.length), ...value];
const str = (field, value) => bytes(field, [...Buffer.from(value)]);
const node = (inputs, outputs, op) => bytes(1, [...inputs.flatMap((i) => str(1, i)), ...outputs.flatMap((o) => str(2, o)), ...str(3, outputs[0]), ...str(4, op)]);
const valueInfo = (name, elemType, dims) =>
  [...str(1, name), ...bytes(2, bytes(1, [...int(1, elemType), ...bytes(2, dims.flatMap((d) => bytes(1, typeof d === "string" ? str(2, d) : int(1, d))))]))];

/** ONNX ModelProto (opset 17) for pixel_values -> logits that traps when it runs. */
function trapGraph() {
  const int64Min = Buffer.alloc(8);
  int64Min.writeBigInt64LE(-(2n ** 63n));
  const FLOAT = 1;
  const INT64 = 7;
  const graph = [
    ...node(["pixel_values"], ["shape"], "Shape"),
    ...node(["shape", "shape"], ["ones"], "Div"),
    ...node(["shape", "shape"], ["zeros"], "Sub"),
    ...node(["zeros", "ones"], ["minus_ones"], "Sub"),
    ...node(["int64_min", "minus_ones"], ["logits"], "Div"),
    ...str(2, "runtime-trap"),
    ...bytes(5, [...str(8, "int64_min"), ...int(1, 1), ...int(2, INT64), ...bytes(9, [...int64Min])]),
    ...bytes(11, valueInfo("pixel_values", FLOAT, ["batch", 3, "height", "width"])),
    ...bytes(12, valueInfo("logits", INT64, [4])),
  ];
  return Buffer.from([...int(1, 8), ...str(2, "forge-verify"), ...bytes(7, graph), ...bytes(8, [...str(1, ""), ...int(2, 17)])]);
}

const REPO_FILES = {
  "config.json": JSON.stringify({ architectures: ["SegformerForSemanticSegmentation"], model_type: "segformer", id2label: { 0: "wall" }, label2id: { wall: 0 } }),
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
  "onnx/model_quantized.onnx": trapGraph(),
};

/** Serves the trap model's repo in place of the Hub, to the page and to the model worker. */
export async function stubTrapRepo(stub) {
  const prefix = `https://huggingface.co/${TRAP_MODEL.id}/resolve/main/`;
  await stub(new RegExp(`^https://huggingface\\.co/${TRAP_MODEL.id}/`), (route) => {
    const url = route.request().url().split("?")[0];
    const body = url.startsWith(prefix) ? REPO_FILES[url.slice(prefix.length)] : undefined;
    return body === undefined
      ? route.fulfill({ status: 404, body: "Entry not found" })
      : route.fulfill({ status: 200, body, headers: { "access-control-allow-origin": "*", "content-length": String(Buffer.byteLength(body)) } });
  });
}

export const TRAP_CHAT = playgroundChat(TRAP_MODEL, "trap");

/**
 * Writes v1 stores once: the curated models plus the trap model as one the user
 * opened, and the trap playground plus `chats`. Unlike seedPlaygrounds it does not
 * rewrite them on the next full load, so what the app learns from the trap survives a reload.
 */
export async function seedTrapStores(page, { models, chats = [] }) {
  await page.goto("/");
  await page.evaluate(
    ({ models, chats }) => {
      localStorage.setItem("forge-models", JSON.stringify({ state: { models, selectedModel: models[0] }, version: 1 }));
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
    },
    { models: [...models, TRAP_MODEL], chats: [TRAP_CHAT, ...chats] }
  );
}

/** Runs the trap model in its playground and returns the error forge.run rejected with. */
export async function triggerTrap(page) {
  const { error } = await runInPlayground(await openPlayground(page, `/c/${TRAP_CHAT.id}`), FIXTURE_INPUTS[TRAP_MODEL.task]());
  if (!error) throw new Error(`${TRAP_MODEL.id} ran instead of trapping ONNX Runtime`);
  return error;
}
