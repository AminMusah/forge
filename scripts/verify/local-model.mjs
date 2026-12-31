import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import { playgroundChat } from "./playground.mjs";
import { FLOAT, PIXELS, bytes, modelProto, node, str, valueInfo } from "./trap.mjs";

/** The name a person gave their own model. A check looks for it, and for the id, in everything the page sends. */
export const SECRET_NAME = "Unreleased Fruit Sorter";

/** pixel_values -> the mean of each colour channel, so a plain red picture is "red" on any machine. */
function colourGraph() {
  return modelProto(
    [
      ...node(["pixel_values"], ["means"], "GlobalAveragePool"),
      ...node(["means"], ["logits"], "Flatten"),
      ...str(2, "colour-classifier"),
      ...PIXELS,
      ...bytes(12, valueInfo("logits", FLOAT, ["batch", 3])),
    ],
    0
  );
}

/** An image classifier as a person's own export folder holds it: no generation_config.json or other optional file. */
export function colourModelFiles(labels = ["red", "green", "blue"]) {
  return {
    "config.json": JSON.stringify({
      architectures: ["ViTForImageClassification"],
      model_type: "vit",
      id2label: { ...labels },
      label2id: Object.fromEntries(labels.map((label, i) => [label, i])),
    }),
    "preprocessor_config.json": JSON.stringify({
      image_processor_type: "ViTImageProcessor",
      do_normalize: false,
      do_rescale: true,
      do_resize: true,
      rescale_factor: 1 / 255,
      size: { height: 16, width: 16 },
    }),
    "onnx/model_quantized.onnx": colourGraph(),
  };
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([size, body, crc]);
}

/** A 16 x 16 PNG of one [r, g, b] colour. */
export function plainPng(colour) {
  const header = Buffer.from([0, 0, 0, 16, 0, 0, 0, 16, 8, 2, 0, 0, 0]);
  const row = Buffer.from([0, ...Array(16).fill(colour).flat()]);
  const pixels = zlib.deflateSync(Buffer.concat(Array(16).fill(row)));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header), pngChunk("IDAT", pixels), pngChunk("IEND", Buffer.alloc(0))]);
}

export const RED = [220, 20, 20];
export const BLUE = [20, 20, 220];
export const picture = (colour) => ({ image: `data:image/png;base64,${plainPng(colour).toString("base64")}` });

const id = "local-model.00000000-0000-4000-8000-000000000000";
export const COLOUR_MODEL = {
  id,
  filesId: `${id}.v1`,
  name: SECRET_NAME,
  description: "Only on this device",
  task: "image-classification",
  runtime: "browser",
  dtype: "q8",
  dtypes: ["q8"],
};
export const COLOUR_CHAT = playgroundChat(COLOUR_MODEL, "colours");

/** Saves the colour model as the app does and opens it, with one playground chat. */
export async function seedLocalModel(page) {
  // Not a page of the app, which would write its own empty stores over these.
  await page.goto("/icon.svg");
  const files = Object.entries(colourModelFiles()).map(([path, body]) => [path, Buffer.from(body).toString("base64")]);
  await page.evaluate(
    async ({ files, model, chat }) => {
      const cache = await caches.open("transformers-cache");
      for (const [path, base64] of files) {
        const body = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        await cache.put(`https://huggingface.co/${model.filesId}/resolve/main/${path}`, new Response(body, { headers: { "content-length": String(body.length) } }));
      }
      localStorage.setItem("forge-models", JSON.stringify({ state: { selectedId: model.id, opened: { [model.id]: model }, learned: {} }, version: 2 }));
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats: [chat] }, version: 1 }));
    },
    { files, model: COLOUR_MODEL, chat: COLOUR_CHAT }
  );
}

/** Writes each folder (its files by path) to disk for `work`, then deletes them. */
export async function withFolders(folders, work) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "forge-verify-"));
  try {
    const paths = Object.entries(folders).map(([name, files]) => {
      for (const [file, body] of Object.entries(files)) {
        const at = path.join(root, name, file);
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.writeFileSync(at, body);
      }
      return [name, path.join(root, name)];
    });
    return await work(Object.fromEntries(paths));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** The Models page's button. The sidebar has one of the same name, before it. */
export const ownModelButton = (page) => page.getByRole("button", { name: "Open your own model" }).last();

/** Gives the open dialog a folder, as its file picker does. */
export const pickFolder = (page, folder) => page.getByLabel("Model folder").setInputFiles(folder);

/** Records every request the page and its workers make. `told()` lists those that carry any of `secrets`, in the address or the body. */
export function recordRequests(context) {
  const requests = [];
  context.on("request", (request) => requests.push(`${request.method()} ${request.url()}\n${request.postData() ?? ""}`));
  return {
    all: requests,
    told: (secrets) => requests.filter((request) => secrets.some((secret) => request.includes(secret) || request.includes(encodeURIComponent(secret)))),
  };
}
