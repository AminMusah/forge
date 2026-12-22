import assert from "node:assert/strict";

import { curatedBrowserModels, transformers } from "../catalog.mjs";
import { importApp } from "../harness.mjs";

export const id = "benchmark.prompt-fits";
export const feature = "benchmark";
export const layer = "catalog";
export const mode = "node";
export const guards = [];
export const files = ["lib/benchmark/workloads.ts", "lib/models.ts", "package.json", "pnpm-lock.yaml"];
export const asserts =
  "The standard chat prompt is between 256 and 1,024 tokens, chat template included, for every curated chat model that runs in the browser and for the tokenizer families people open from the Hub";
export const hub = true;
export const retries = 3;
export const timeoutMs = 180_000;

/** One small public model per tokenizer family. */
const FAMILIES = ["HuggingFaceTB/SmolLM2-135M-Instruct", "onnx-community/Llama-3.2-1B-Instruct", "onnx-community/gemma-3-1b-it-ONNX", "onnx-community/Qwen3-0.6B-ONNX", "onnx-community/Phi-3.5-mini-instruct-onnx-web"];

export async function run({ evidence }) {
  const { CHAT_V1, CHAT_PROMPT_TOKENS } = await importApp("lib/benchmark/workloads.ts");
  const { AutoTokenizer } = await transformers();
  const curated = (await curatedBrowserModels()).filter((model) => model.task === "text-generation").map((model) => model.id);
  assert.ok(curated.length > 0, "lib/models.ts curates no chat model for the browser");
  const tokens = {};
  for (const modelId of [...curated, ...FAMILIES]) {
    const tokenizer = await AutoTokenizer.from_pretrained(modelId);
    tokens[modelId] = tokenizer.apply_chat_template([{ role: "user", content: CHAT_V1.prompt }], { add_generation_prompt: true, return_tensor: false, return_dict: false }).length;
  }
  evidence.note("prompt tokens", tokens);
  const { min, max } = CHAT_PROMPT_TOKENS;
  assert.deepEqual(Object.entries(tokens).filter(([, count]) => count < min || count > max), [], `outside ${min}-${max} tokens`);
}
