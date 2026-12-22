/// <reference lib="webworker" />
import {
  InterruptableStoppingCriteria,
  RawImage,
  TextStreamer,
  env,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
  type TextGenerationPipeline,
} from "@huggingface/transformers";

import type { HfTask } from "@/lib/hf-tasks";
import type { Dtype } from "@/lib/model-cache";


/**
 * Which graphs to quantize, per task.
 *
 * Whisper: the encoder is the small graph and degrades badly quantized; the
 * decoder is the bulk of the weights and holds up at q4.
 */
type GraphDtype = Dtype | "fp32";

function dtypeFor(
  task: HfTask,
  dtype: Dtype
): Dtype | Record<string, GraphDtype> {
  if (task === "automatic-speech-recognition") {
    return { encoder_model: "fp32", decoder_model_merged: dtype };
  }
  return dtype;
}


/**
 * The generic inference primitive. Runs any pipeline task and returns its native
 * output verbatim — the shape the descriptor promises the agent. No per-task code
 * here: decoding the input and calling the pipe is uniform.
 */
async function run(request: Extract<WorkerRequest, { type: "run" }>) {
  const { id, modelId, dtype, task, input } = request;
  const loadStart = performance.now();
  const loaded = await load(modelId, dtype, task, id);
  const loadMs = performance.now() - loadStart;
  if (loaded.kind !== "pipeline") throw new Error("Wrong model loaded.");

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

  // Time the inference ONLY — image decoding and argument shuffling above are
  // input prep, and folding them in would flatter or blame the model for work it
  // didn't do.
  // Object detection filters by score AT THE PIPELINE, and transformers.js
  // defaults that threshold to 0.9 — high enough that a model like DETR drops
  // most real detections before the generated UI (or its score slider) ever
  // sees them, so the playground renders no boxes on any but the most obvious
  // images. Seed a low floor so the pipeline returns generously; the UI slider
  // is what the user actually filters with. An explicit threshold from the
  // generated code still wins.
  const options: Record<string, unknown> = { ...(input.options ?? {}) };
  if (
    (task === "object-detection" || task === "zero-shot-object-detection") &&
    options.threshold === undefined
  ) {
    options.threshold = 0.1;
  }

  const inferStart = performance.now();
  const data = await loaded.pipe(...args, options);
  const inferenceMs = performance.now() - inferStart;

  post({ type: "stats", id, loadMs, tokensPerSecond: 0, inferenceMs });
  post({ type: "result", id, data });
}
