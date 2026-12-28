import type { PretrainedConfig } from "@huggingface/transformers";

import { dtypePlan, hfTasks, taskSpec, type HfTask, type SettingsKind } from "@/lib/tasks";

import type { LocalFiles } from "./local-store";
import { probeHubModel, type ProbeRejection } from "./registry";
import { transformers } from "./runtime";
import type { Dtype } from "./spec";

/** A folder the user picked, once it is known to hold a model. */
export interface LocalFolder {
  name: string;
  /** What its config.json says the model is for. Null when that names no task Forge runs. */
  suggested: HfTask | null;
  config: ModelConfig;
  /** By the path transformers.js reads them at, whichever way the folder is laid out. */
  files: LocalFiles;
}

interface ModelConfig {
  model_type?: string;
  architectures?: unknown;
  "transformers.js_config"?: Record<string, unknown>;
}

/** One quantization the folder holds, with every file it needs and none of the others. */
export interface LocalVersion {
  dtype: Dtype;
  files: LocalFiles;
  bytes: number;
}

/** `why` is a sentence for the user. */
export type Answer<T> = ({ ok: true } & T) | { ok: false; why: string };

const SETTINGS: Record<SettingsKind, { files: readonly string[]; does: string }> = {
  tokenizer: { files: ["tokenizer.json", "tokenizer_config.json"], does: "turn text into the numbers the model reads" },
  preprocessor: { files: ["preprocessor_config.json"], does: "prepare an image or a sound the way the model was trained on" },
};

const OTHER_FORMATS: [RegExp, string][] = [
  [/\.(safetensors|bin|pt|pth|ckpt)$/i, "PyTorch"],
  [/\.(pb|h5|keras|tflite)$/i, "TensorFlow"],
  [/\.gguf$/i, "GGUF"],
];

/** Where weights kept beside a graph go: "model.onnx_data", then "model.onnx_data_1" and on. */
const GRAPH = /\.onnx$/;
const WEIGHTS = /\.onnx_data(_\d+)?$/;
/** Settings a model may read. Anything else at the top of the folder (weights of another format, a README) stays where it is. */
const SETTINGS_FILE = /\.(json|jinja|txt)$/;
const LARGEST_SETTINGS_FILE = 64 * 1024 * 1024;

const list = (names: readonly string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);
const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/** A repository cloned without Git LFS holds a note of about 130 bytes in place of each large file. */
const isLfsNote = async (file: Blob) => file.size < 1024 && (await file.text()).startsWith("version https://git-lfs");

/**
 * Finds the model in the files of a folder. Takes the layout of a Hub repo
 * (graphs in onnx/) and of Hugging Face's exporter (graphs beside config.json).
 */
export async function readFolder(picked: readonly File[]): Promise<Answer<{ folder: LocalFolder }>> {
  // A browser that can't pick folders gives bare names.
  const byPath = new Map(picked.map((file) => [file.webkitRelativePath || file.name, file]));
  const paths = [...byPath.keys()];
  const graphs = paths.filter((path) => GRAPH.test(path));
  if (graphs.length === 0) {
    const other = OTHER_FORMATS.find(([format]) => paths.some((path) => format.test(path)))?.[1];
    return {
      ok: false,
      why: other
        ? `This folder holds a ${other} model. Forge runs ONNX models, so export it to ONNX first.`
        : "There is no .onnx file in this folder.",
    };
  }

  const configs = paths.filter((path) => fileName(path) === "config.json").sort((a, b) => a.length - b.length);
  if (configs.length === 0) return { ok: false, why: "This folder has no config.json, the file that says what kind of model this is. It is saved beside the model when you export it. If the model is an image classifier, you can choose its .onnx file by itself instead." };
  const root = folderOf(configs[0]);
  let config: ModelConfig | null = null;
  try {
    config = JSON.parse(await byPath.get(configs[0])!.text()) as ModelConfig | null;
  } catch {
    // Told below, with a config.json that parses into something else.
  }
  if (typeof config !== "object" || config === null) return { ok: false, why: "The config.json in this folder can't be read. It may be damaged or cut short." };

  const files = new Map<string, Blob>();
  for (const [path, file] of byPath) {
    if (!path.startsWith(root)) continue;
    const inside = path.slice(root.length);
    if (GRAPH.test(inside) || WEIGHTS.test(inside) || inside.endsWith(".onnx.data")) {
      const at = folderOf(inside);
      if (at === "onnx/") files.set(inside, file);
      else if (at === "" && !files.has(`onnx/${inside}`)) files.set(`onnx/${inside}`, file);
    } else if (!inside.includes("/") && SETTINGS_FILE.test(inside) && file.size <= LARGEST_SETTINGS_FILE) files.set(inside, file);
  }

  const folder = { name: root.split("/").at(-2) || "My model", config, files };
  return { ok: true, folder: { ...folder, suggested: suggest(folder) } };
}

/** The runnable task whose class names fit best, among those whose settings files are here: a speech and a text classifier have the same ending. */
function suggest({ config, files }: Pick<LocalFolder, "config" | "files">): HfTask | null {
  const classes = Array.isArray(config.architectures) ? config.architectures.filter((name) => typeof name === "string") : [];
  let best: { task: HfTask; fit: number; whole: boolean } | null = null;
  for (const task of hfTasks) {
    const spec = taskSpec(task);
    if (spec.surface === null) continue;
    const fit = Math.max(0, ...spec.local.heads.filter((head) => classes.some((name) => name.endsWith(head))).map((head) => head.length));
    if (fit === 0) continue;
    const whole = missingSettings(task, files).length === 0;
    if (!best || Number(whole) > Number(best.whole) || (whole === best.whole && fit > best.fit)) best = { task, fit, whole };
  }
  return best?.task ?? null;
}

function missingSettings(task: HfTask, files: LocalFiles): { file: string; does: string }[] {
  const spec = taskSpec(task);
  if (spec.surface === null) return [];
  return spec.local.needs.flatMap((kind) => SETTINGS[kind].files.filter((file) => !files.has(file)).map((file) => ({ file, does: SETTINGS[kind].does })));
}

const REJECTED: Record<Exclude<ProbeRejection, "no-graphs-for-task">, (config: ModelConfig) => string> = {
  "no-config": () => "The config.json in this folder has no model_type, so Forge can't tell what kind of model this is.",
  "unsupported-architecture": ({ model_type }) => `Forge can't run this kind of model yet: "${model_type}".`,
};

/** The quantizations in the folder that can run `task`, smallest first, or the one thing that is in the way. */
export async function versionsFor(task: HfTask, { config, files }: LocalFolder): Promise<Answer<{ versions: LocalVersion[] }>> {
  const missing = missingSettings(task, files);
  if (missing.length > 0) return { ok: false, why: `This folder has no ${list(missing.map(({ file }) => file))}, which Forge needs to ${missing[0].does}.` };

  const probe = (siblings: string[]) => probeHubModel(task, { id: "local", siblings, config });
  let graphs = files;
  let probed = await probe([...files.keys()]);
  if (!probed.ok && probed.reason !== "no-graphs-for-task") return { ok: false, why: REJECTED[probed.reason](config) };
  if (!probed.ok) {
    // One graph under a name of its own can only be the model, when the task needs a single one.
    const found = [...files.keys()].filter((path) => GRAPH.test(path));
    const wanted = await graphsOf(task, config, "fp32");
    if (found.length === 1 && wanted.length === 1 && ![...files.keys()].some((path) => WEIGHTS.test(path))) {
      graphs = new Map([...files].map(([path, file]) => [path.startsWith(found[0]) ? wanted[0] + path.slice(found[0].length) : path, file]));
      probed = await probe([...graphs.keys()]);
    }
    if (!probed.ok) {
      return { ok: false, why: `This task needs ${list(wanted.map(fileName))}, and this folder has ${list(found.map(fileName))}. Check the task, or export the model for it.` };
    }
  }

  const versions = await Promise.all(probed.dtypes.map((dtype) => version(task, dtype, config, graphs)));
  for (const { files } of versions) {
    for (const [path, file] of files) {
      if (GRAPH.test(path) && (await isLfsNote(file))) {
        return { ok: false, why: `${fileName(path)} is only a placeholder: the folder was copied without its large files. Download them with "git lfs pull", then pick the folder again.` };
      }
      if (graphs.has(`${path}.data`)) {
        return { ok: false, why: `This model keeps its weights in ${fileName(path)}.data, which browsers can't load. Export it again as a single .onnx file.` };
      }
    }
  }
  return { ok: true, versions: versions.sort((a, b) => a.bytes - b.bytes) };
}

async function graphsOf(task: HfTask, config: ModelConfig, dtype: Dtype): Promise<string[]> {
  const { ModelRegistry } = await transformers();
  const files = await ModelRegistry.get_model_files("local", { config: config as unknown as PretrainedConfig, dtype: dtypePlan(task, dtype), device: "webgpu" });
  return files.filter((file) => GRAPH.test(file));
}

async function version(task: HfTask, dtype: Dtype, config: ModelConfig, files: LocalFiles): Promise<LocalVersion> {
  const graphs = await graphsOf(task, config, dtype);
  const kept = new Map([...files].filter(([path]) => !path.startsWith("onnx/")));
  const weights: Record<string, number> = {};
  for (const graph of graphs) {
    kept.set(graph, files.get(graph)!);
    const beside = [...files.keys()].filter((path) => path.startsWith(`${graph}_data`));
    for (const path of beside) kept.set(path, files.get(path)!);
    if (beside.length > 0) weights[fileName(graph)] = beside.length;
  }
  // The exporter doesn't say which graphs keep their weights in files beside them, and transformers.js only looks where config.json tells it to.
  const settings = { ...config["transformers.js_config"], use_external_data_format: weights };
  kept.set("config.json", new Blob([JSON.stringify({ ...config, "transformers.js_config": settings })], { type: "application/json" }));
  return { dtype, files: kept, bytes: [...kept.values()].reduce((sum, { size }) => sum + size, 0) };
}
