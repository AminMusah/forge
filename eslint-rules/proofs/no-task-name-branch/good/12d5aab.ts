/// <reference lib="webworker" />
import {
  InterruptableStoppingCriteria,
  RawImage,
  TextStreamer,
  env,
  pipeline,
  type TextGenerationPipeline,
} from "@huggingface/transformers";

import type { Dtype } from "@/lib/model-cache";
import { checkShape } from "@/lib/output-shape";
import { TASKS, dtypePlan, playgroundContract, taskSpec, type HfTask } from "@/lib/tasks";

/**
 * The generic inference primitive. Runs any playground task and returns the
 * output its Shape promises the generated UI. Per-task behaviour comes from the
 * task's contract in lib/tasks.ts; decoding the input and calling the pipe is
 * uniform.
 */
async function run(request: Extract<WorkerRequest, { type: "run" }>) {
  const { id, modelId, dtype, task, input } = request;
  const contract = playgroundContract(task);
  const loadStart = performance.now();
  const pipe = await load(modelId, dtype, task, id);
  const loadMs = performance.now() - loadStart;

  post({ type: "progress", id, text: "Running…" });

  // RawImage handles a data URL in-worker (no main-thread decode). Audio was
  // decoded to samples by the bridge. Text passes straight through.
  const image = input.image ? await RawImage.fromURL(input.image) : undefined;
  const primary = input.audioSamples ?? image ?? input.text;
  const text = input.text;

  // Arrange the pipeline's positional args from which inputs are present — the
  // one place multi-input lives, and it keys off input SHAPE, not task name.
  let args: unknown[];
  if (input.labels?.length) {
    // zero-shot-*: (image|audio|text, candidate_labels)
    args = [primary ?? "", input.labels];
  } else if (input.context !== undefined) {
    // question-answering: (question, context)
    args = [text ?? "", input.context];
  } else if (image !== undefined && text !== undefined) {
    // document-question-answering: (image, question)
    args = [image, text];
  } else {
    // single input
    args = [primary ?? ""];
  }

  // An option the generated code set to undefined must not erase a default.
  const options = {
    ...contract.runDefaults,
    ...Object.fromEntries(Object.entries(input.options ?? {}).filter(([, value]) => value !== undefined)),
  };

  // Time the inference ONLY — image decoding and argument shuffling above are
  // input prep, and folding them in would flatter or blame the model for work it
  // didn't do.
  const inferStart = performance.now();
  const raw = await pipe(...args, options);
  const inferenceMs = performance.now() - inferStart;

  const data = contract.adaptOutput ? contract.adaptOutput(raw) : raw;
  const problems = checkShape(contract.shape, data);
  if (problems.length) throw new OutputContractError(task, problems);

  post({ type: "stats", id, loadMs, tokensPerSecond: 0, inferenceMs });
  post({ type: "result", id, data });
}

