import type { Model } from "@/lib/types";
import { taskSpec } from "@/lib/tasks";

/**
 * A browser model on the landing gallery. `downloadBytes` is what pipeline()
 * fetches for its default dtype, written down because measuring it costs a burst
 * of Hub requests per card on first paint; verify:catalog fails when it drifts
 * more than 10% from transformers.js's own file list. `order` places the card:
 * the tiny, instant demos first, the slow chat model last.
 */
export interface GalleryModel extends Model {
  runtime: "browser";
  order: number;
  downloadBytes: number;
}

export function isGalleryModel(model: Model): model is GalleryModel {
  return "downloadBytes" in model;
}

/** Curated defaults; users add more via Hugging Face model search. */
export const defaultModels: (Model | GalleryModel)[] = [
  {
    id: "meta-llama/Llama-3.3-70B-Instruct",
    name: "Llama 3.3 70B Instruct",
    description: "Versatile all-rounder for complex work",
    task: "text-generation",
  },
  {
    id: "openai/gpt-oss-120b",
    name: "GPT-OSS 120B",
    description: "High-performance open reasoning model",
    task: "text-generation",
  },
  {
    id: "meta-llama/Llama-3.1-8B-Instruct",
    name: "Llama 3.1 8B Instruct",
    description: "Lightweight and low-latency",
    task: "text-generation",
  },
  {
    id: "onnx-community/Qwen2.5-0.5B-Instruct",
    name: "Qwen2.5 0.5B (local)",
    description: "Runs in your browser on WebGPU",
    task: "text-generation",
    runtime: "browser",
    order: 6,
    downloadBytes: 793_197_262,
  },
  {
    id: "onnx-community/whisper-base",
    name: "Whisper Base (local)",
    description: "Transcribes on your GPU · the audio never leaves your machine",
    task: "automatic-speech-recognition",
    runtime: "browser",
    order: 4,
    downloadBytes: 208_840_059,
  },
  {
    id: "Xenova/detr-resnet-50",
    name: "DETR ResNet-50 (local)",
    description: "Detects objects in images · runs on your GPU",
    task: "object-detection",
    // The first playground task: no bespoke surface, its UI is generated from
    // the object-detection contract in lib/tasks.ts. Any browser object-detection model works.
    runtime: "browser",
    order: 3,
    downloadBytes: 107_871_982,
  },
  {
    id: "Xenova/segformer-b0-finetuned-ade-512-512",
    name: "SegFormer B0 (local)",
    description: "Labels every pixel in a scene · runs on your GPU",
    task: "image-segmentation",
    runtime: "browser",
    // Ships no q4 build; q8 is its smallest, and at 4MB it's the fastest
    // on-device demo Forge has.
    dtype: "q8",
    order: 1,
    downloadBytes: 4_426_193,
  },
  {
    id: "Xenova/modnet",
    name: "MODNet (local)",
    description: "Cuts the subject out of a photo · the image never leaves your machine",
    task: "background-removal",
    runtime: "browser",
    order: 2,
    downloadBytes: 23_132_531,
  },
  {
    id: "Xenova/clip-vit-base-patch32",
    name: "CLIP ViT-B/32 (local)",
    description: "Sorts images by labels you write yourself · runs on your GPU",
    task: "zero-shot-image-classification",
    runtime: "browser",
    order: 5,
    downloadBytes: 191_633_415,
  },
];

/**
 * What a fresh user lands on in chat. Deliberately the LOCAL model: it needs no
 * credentials, so it's the one chat that works on first open — cloud models are
 * strict-BYO and would 401 without a token. Local-open is the point; cloud is a
 * step-up. (Existing users keep their persisted selection; this is the default
 * only for someone with no stored choice.)
 */
export const defaultChatModel: Model =
  defaultModels.find((m) => m.runtime === "browser" && taskSpec(m.task).surface === "chat") ??
  defaultModels[0];
