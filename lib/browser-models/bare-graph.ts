import type { HfTask } from "@/lib/tasks";

import type { Answer, LocalVersion } from "./local-folder";
import { CACHE_NAME, cachedFile } from "./runtime";
import { BlobReader, DamagedGraph, FLOAT, constant, lengthPrefix, node, tensor } from "./onnx-bytes";

/**
 * Runs an image classifier that comes as one .onnx file, with none of the
 * settings an exported folder has. The graph says which shape of picture it
 * takes and how many answers it gives; its user says the rest. transformers.js
 * feeds a ViT `pixel_values` (batch, 3, height, width) and reads `logits`
 * (batch, labels), so the graph is wrapped in nodes that turn the one into what
 * it takes and what it gives into the other. Its own nodes stay as they are.
 */
export interface BareClassifier {
  name: string;
  file: Blob;
  graph: Graph;
  /** Null when the graph takes any size. */
  height: number | null;
  width: number | null;
  /** How many labels it needs. Null when the graph doesn't say. */
  labels: number | null;
}

/** The one task a graph alone says enough about. */
export const BARE_TASK = "image-classification" satisfies HfTask;

/** For a file picker. */
export const BARE_FILE = ".onnx";

/** What the user says about a bare classifier. */
export interface BareSettings {
  /** In the order of the model's answers. */
  labels: string[];
  height: number;
  width: number;
  scaling: Scaling;
}

/** How a colour from 0 to 255 is scaled before the model sees it. */
const SCALINGS = {
  "zero-to-one": { says: "0 to 1", rescale: true, mean: null, std: null },
  imagenet: { says: "ImageNet mean and deviation", rescale: true, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
  "minus-one-to-one": { says: "-1 to 1", rescale: true, mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] },
  none: { says: "0 to 255, unscaled", rescale: false, mean: null, std: null },
} as const;
export type Scaling = keyof typeof SCALINGS;
export const scalings = Object.entries(SCALINGS).map(([id, { says }]) => ({ id: id as Scaling, says }));

type Dim = number | null;
interface Port {
  name: string;
  type: number;
  /** Null when the graph doesn't give its shape. */
  dims: Dim[] | null;
  at: number;
  end: number;
}

interface Graph {
  /** Where the GraphProto field begins and its content begins and ends. */
  at: number;
  start: number;
  end: number;
  input: Port;
  output: Port;
  channelsLast: boolean;
  grey: boolean;
  /** One number for two labels: how sure it is of the second. */
  binary: boolean;
  /** The operation that makes the output. */
  lastOp: string;
  /** Where nodes name the input and the output. */
  uses: { name: string; start: number; end: number }[];
}

async function readPort(reader: BlobReader, at: number, start: number, end: number): Promise<Port> {
  const port: Port = { name: "", type: 0, dims: null, at, end };
  for await (const info of reader.fields(start, end)) {
    if (info.field === 1) port.name = await reader.text(info.start, info.end);
    if (info.field !== 2) continue;
    for await (const type of reader.fields(info.start, info.end)) {
      if (type.field !== 1) continue;
      for await (const part of reader.fields(type.start, type.end)) {
        if (part.field === 1) port.type = part.value;
        if (part.field !== 2) continue;
        port.dims = [];
        for await (const dim of reader.fields(part.start, part.end)) {
          let size: Dim = null;
          // A size of 0 or below (a varint past 2^53) is how some exporters say "any".
          for await (const { field, value } of reader.fields(dim.start, dim.end)) if (field === 1 && value > 0 && Number.isSafeInteger(value)) size = value;
          port.dims.push(size);
        }
      }
    }
  }
  return port;
}

const no = (why: string) => ({ ok: false as const, why });
const NOT_A_CLASSIFIER = "Forge can open a single .onnx file only when it is an image classifier. For any other model, pick its folder.";

export async function readBareClassifier(file: File): Promise<Answer<{ classifier: BareClassifier }>> {
  if (!file.name.toLowerCase().endsWith(".onnx")) return no("That isn't an .onnx file.");
  try {
    return await read(file);
  } catch (error) {
    if (error instanceof DamagedGraph) return no("This file can't be read as an ONNX model. It may be damaged or cut short.");
    throw error;
  }
}

async function read(file: File): Promise<Answer<{ classifier: BareClassifier }>> {
  const reader = new BlobReader(file);
  let found: { at: number; start: number; end: number } | null = null;
  for await (const { field, at, start, end } of reader.fields(0, file.size)) if (field === 7) found = { at, start, end };
  if (!found) throw new DamagedGraph("no graph");

  const inputs: Port[] = [];
  const outputs: Port[] = [];
  const weights = new Set<string>();
  const makers = new Map<string, string>();
  const names: Graph["uses"] = [];
  for await (const part of reader.fields(found.start, found.end)) {
    if (part.field === 1) {
      let op = "";
      const made: string[] = [];
      for await (const { field, start, end } of reader.fields(part.start, part.end)) {
        if (field === 4) op = await reader.text(start, end);
        if (field !== 1 && field !== 2) continue;
        const name = await reader.text(start, end);
        names.push({ name, start, end });
        if (field === 2) made.push(name);
      }
      for (const name of made) makers.set(name, op);
    } else if (part.field === 5) {
      for await (const { field, value, start, end } of reader.fields(part.start, part.end)) {
        if (field === 8) weights.add(await reader.text(start, end));
        // TensorProto.data_location EXTERNAL
        if (field === 14 && value === 1) return no("This model keeps its weights in a second file, which a single .onnx file can't bring along. Export it again with the weights inside.");
      }
    } else if (part.field === 11) inputs.push(await readPort(reader, part.at, part.start, part.end));
    else if (part.field === 12) outputs.push(await readPort(reader, part.at, part.start, part.end));
  }

  // Older exporters list the weights among the inputs.
  const [input, ...moreInputs] = inputs.filter(({ name }) => !weights.has(name));
  const [output, ...moreOutputs] = outputs;
  if (!input || !output) throw new DamagedGraph("no input or output");
  if (moreInputs.length > 0) return no(`This model takes ${moreInputs.length + 1} inputs, and an image classifier takes one picture. ${NOT_A_CLASSIFIER}`);
  if (moreOutputs.length > 0) return no(`This model gives ${moreOutputs.length + 1} outputs, and an image classifier gives one list of scores. ${NOT_A_CLASSIFIER}`);
  if (input.dims?.length !== 4) return no(`This model doesn't take a picture. ${NOT_A_CLASSIFIER}`);

  const [batch, ...sizes] = input.dims;
  if (batch !== null && batch !== 1) return no(`This model takes ${batch} pictures at a time. Export it again for one picture at a time.`);
  const isColour = (size: Dim) => size === 1 || size === 3;
  const channelsLast = !isColour(sizes[0]) && isColour(sizes[2]);
  const channels = channelsLast ? sizes[2] : sizes[0];
  if (channels !== null && !isColour(channels)) return no(`This model takes pictures with ${channels} colour channels. Forge can give it 3 (colour) or 1 (grey).`);
  const [height, width] = channelsLast ? sizes : sizes.slice(1);

  // (batch, labels), and any number of sizes of 1 after them.
  const [, scores = null, ...rest] = output.dims ?? [];
  if (output.dims && (output.dims.length < 2 || rest.some((size) => size !== null && size !== 1))) return no(`This model doesn't give one list of scores for a picture. ${NOT_A_CLASSIFIER}`);

  const binary = scores === 1;
  return {
    ok: true,
    classifier: {
      name: file.name.replace(/\.onnx$/i, ""),
      file,
      height,
      width,
      labels: binary ? 2 : scores,
      graph: {
        ...found,
        input,
        output,
        channelsLast,
        grey: channels === 1,
        binary,
        lastOp: makers.get(output.name) ?? "",
        uses: names.filter(({ name }) => name === input.name || name === output.name),
      },
    },
  };
}

/** The user's graph with Forge's nodes around it. Its weights are not copied: the result refers to the file. */
export function wrapGraph({ file, graph }: Pick<BareClassifier, "file" | "graph">): Blob {
  const { input, output } = graph;
  /** The names of the graph's own ends. They change, length kept, where they are the names transformers.js uses. */
  const own = (name: string) => (name === "pixel_values" || name === "logits" ? `${name.slice(0, -1)}_` : name);

  const head: number[] = [];
  const tail: number[] = [];
  const chain = (into: number[], from: string, steps: ((from: string, to: string) => number[])[], to: string) => {
    let at = from;
    steps.forEach((step, i) => {
      const next = i === steps.length - 1 ? to : `forge/${to}/${i}`;
      into.push(...step(at, next));
      at = next;
    });
  };

  chain(
    head,
    "pixel_values",
    [
      // The weights Pillow and OpenCV use for grey.
      ...(graph.grey ? [(a: string, b: string) => node("Conv", [a, "forge/grey"], b)] : []),
      ...(graph.channelsLast ? [(a: string, b: string) => node("Transpose", [a], b, { name: "perm", ints: [0, 2, 3, 1] })] : []),
      (a, b) => (input.type === FLOAT || input.type === 0 ? node("Identity", [a], b) : node("Cast", [a], b, { name: "to", int: input.type })),
    ],
    own(input.name)
  );
  if (graph.grey) head.push(...constant("forge/grey", [1, 3, 1, 1], [0.299, 0.587, 0.114]));

  const isProbability = graph.lastOp === "Softmax" || (graph.binary && graph.lastOp === "Sigmoid");
  chain(
    tail,
    own(output.name),
    [
      (a, b) => node("Cast", [a], b, { name: "to", int: FLOAT }),
      (a, b) => node("Flatten", [a], b, { name: "axis", int: 1 }),
      // One number for two labels: p becomes (1 - p, p), and a raw score x becomes (0, x), which softmax turns into the same pair.
      ...(graph.binary
        ? [(a: string, b: string) => [...node("Sub", [isProbability ? "forge/one" : a, a], "forge/first"), ...node("Concat", ["forge/first", a], b, { name: "axis", int: 1 })]]
        : []),
      // transformers.js applies softmax to what it gets, and softmax of the logarithm gives a probability back.
      (a, b) => node(isProbability ? "Log" : "Identity", [a], b),
    ],
    "logits"
  );
  if (graph.binary && isProbability) tail.push(...constant("forge/one", [1], [1]));
  tail.push(...tensor(11, "pixel_values", ["batch", 3, "height", "width"]), ...tensor(12, "logits", ["batch", "labels"]));

  const encoder = new TextEncoder();
  const edits = [
    { start: input.at, end: input.end, bytes: new Uint8Array() },
    { start: output.at, end: output.end, bytes: new Uint8Array() },
    ...graph.uses.filter(({ name }) => own(name) !== name).map(({ name, start, end }) => ({ start, end, bytes: encoder.encode(own(name)) })),
  ].sort((a, b) => a.start - b.start);

  const body: (Blob | Uint8Array<ArrayBuffer>)[] = [];
  let at = graph.start;
  for (const { start, end, bytes } of edits) {
    body.push(file.slice(at, start), bytes);
    at = end;
  }
  body.push(file.slice(at, graph.end));
  const wrapped = new Blob([new Uint8Array(head), ...body, new Uint8Array(tail)]);
  return new Blob([file.slice(0, graph.at), new Uint8Array(lengthPrefix(7, wrapped.size)), wrapped, file.slice(graph.end)]);
}

/** The bare classifier as the files of an exported folder. */
export function bareVersion(classifier: BareClassifier, settings: BareSettings): LocalVersion {
  const { labels, height, width, scaling } = settings;
  const { rescale, mean, std } = SCALINGS[scaling];
  const json = (value: unknown) => new Blob([JSON.stringify(value)], { type: "application/json" });
  const files = new Map<string, Blob>([
    [
      "config.json",
      json({
        model_type: "vit",
        architectures: ["ViTForImageClassification"],
        id2label: { ...labels },
        label2id: Object.fromEntries(labels.map((label, i) => [label, i])),
        forge_settings: settings,
      }),
    ],
    [
      "preprocessor_config.json",
      json({
        image_processor_type: "ViTImageProcessor",
        do_resize: true,
        size: { height, width },
        do_rescale: rescale,
        rescale_factor: 1 / 255,
        do_normalize: mean !== null,
        ...(mean && { image_mean: mean, image_std: std }),
      }),
    ],
    ["onnx/model.onnx", wrapGraph(classifier)],
  ]);
  return { dtype: "fp32", files, bytes: [...files.values()].reduce((sum, { size }) => sum + size, 0) };
}

/** What the user said about a saved bare classifier, for its next file. Null for a model that came as a folder. */
export async function savedBareSettings(filesId: string): Promise<BareSettings | null> {
  const cache = await caches.open(CACHE_NAME);
  const config = await (await cache.match(cachedFile(filesId, "config.json")))?.json();
  return config?.forge_settings ?? null;
}
