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

// Fetch weights from the Hub, never from our own origin. Left on, the library
// probes `/models/<id>/…` first — and Forge *has* a /models route, so those
// probes hit our own app before falling back.
env.allowLocalModels = false;

/**
 * Runs a Hugging Face model locally, on the user's GPU. Lives in a worker
 * because inference is a tight compute loop — on the main thread it would
 * freeze the tab for the whole reply, taking the stop button with it.
 *
 * One worker, one warm model: the weights are hundreds of MB and take tens of
 * seconds to compile, so loading them per chat would exhaust GPU memory. Adding
 * a task means adding a branch here and a surface component — nothing else.
 */

export type WorkerRequest =
  | {
      type: "generate";
      id: string;
      modelId: string;
      dtype: Dtype;
      messages: ChatTurn[];
    }
  // Audio arrives already decoded to 16kHz mono: decodeAudioData lives on
  // AudioContext, which a worker doesn't have.
  | {
      type: "transcribe";
      id: string;
      modelId: string;
      dtype: Dtype;
      audio: Float32Array;
    }
  // The generic primitive behind the playground: run ANY pipeline task and hand
  // back its native output. One branch covers object-detection, classification,
  // segmentation… because pipeline() is uniform. This is what a generated UI
  // calls (via the forge bridge) — the agent never writes inference, only the UI
  // that renders `data`.
  | {
      type: "run";
      id: string;
      modelId: string;
      dtype: Dtype;
      task: HfTask;
      input: RunInput;
    }
  // The command palette's tool-calling path. Distinct from `generate`: it hands
  // the tokenizer a `tools` list, decodes WITH special tokens (the model's call
  // is delimited by them), and returns the raw model turn in one shot rather than
  // streaming — a routed command isn't a chat reply.
  | {
      type: "route";
      id: string;
      modelId: string;
      dtype: Dtype;
      messages: RouteTurn[];
      tools: unknown[];
    }
  // Download and compile ahead of time, so the first message streams at once.
  | { type: "preload"; id: string; modelId: string; dtype: Dtype; task: HfTask }
  // Drop the warm model and free its GPU memory. Carries the modelId rather than
  // the full load key: the caller (removing a downloaded model) knows the model,
  // not which task/dtype it happens to be warm under. An unmatched id is a no-op,
  // so releasing something that isn't loaded is harmless.
  | { type: "release"; id: string; modelId: string }
  // Names the request it cancels: the worker is shared by chat, dictation and
  // every playground run, so an unaddressed interrupt would cancel whichever
  // job happened to be running.
  | { type: "interrupt"; id: string }
  // Sent once, before any job, by a development build whose page asked for
  // ?forge-device=wasm (see getWorker). Never sent in production.
  | { type: "configure"; device: "wasm" };

/** What a generic run feeds the model. run() arranges positional args from which
 *  of these are present — covering single-input, zero-shot (+labels) and QA
 *  (+context) without per-task-NAME code. */
export interface RunInput {
  /** A data URL — the worker decodes it to a RawImage. */
  image?: string;
  /** A data URL the iframe passes. The BRIDGE decodes it (AudioContext isn't in
   *  the worker): to the tuned transcribe path for ASR, or to `audioSamples` for
   *  any other audio pipeline task. */
  audio?: string;
  /** 16kHz mono samples the bridge decoded from `audio` — the worker's primary
   *  input for non-ASR audio tasks (audio-classification, …). */
  audioSamples?: Float32Array;
  text?: string;
  /** Candidate labels for zero-shot tasks — the pipeline's 2nd positional arg. */
  labels?: string[];
  /** Context passage for question-answering — the pipeline's 2nd positional arg. */
  context?: string;
  /** Passed straight through to the pipeline (e.g. object-detection `threshold`). */
  options?: Record<string, unknown>;
}

export type WorkerResponse =
  | { type: "progress"; id: string; text: string }
  | { type: "token"; id: string; delta: string }
  // Perf signals for a browser run, posted just before the terminal message.
  // loadMs is universal (~0 when already warm); the second number depends on the
  // task, because a classifier emits no tokens and a chat model has no single
  // "run" — whichever doesn't apply is 0.
  | {
      type: "stats";
      id: string;
      loadMs: number;
      /** Generation rate. 0 for a pipeline run. */
      tokensPerSecond: number;
      /** Wall time of one pipeline call. 0 for streamed generation. */
      inferenceMs: number;
    }
  | { type: "done"; id: string }
  // The whole result at once — a pipeline task's native JSON output. Distinct
  // from `token` (streamed text): a detection result is boxes, not a stream.
  | { type: "result"; id: string; data: unknown }
  // `fatal`: this worker shouldn't be reused. See the catch in the message loop.
  | { type: "error"; id: string; message: string; fatal: boolean };

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * A turn in a tool-calling exchange. The palette sends a single user turn today;
 * the shape allows the `tool`/`assistant`-with-tool_calls turns a future
 * multi-step chain would feed back, so the worker path needn't change for it.
 */
export interface RouteTurn {
  role: "user" | "assistant" | "tool";
  content?: string;
  tool_calls?: unknown[];
}

/**
 * A pipeline whose task we don't special-case: object-detection, image
 * classification, and every other uniform pipeline task. Typed as a callable
 * with dispose() rather than `any`, so the generic run() and the eviction path
 * stay honest.
 */
type GenericPipe = {
  // Variadic: single-input tasks call (input, options); multi-input ones call
  // (primary, secondary, options) — run() arranges the args.
  (...args: unknown[]): Promise<unknown>;
  dispose(): Promise<void>;
};

type Loaded =
  | { kind: "text-generation"; pipe: TextGenerationPipeline }
  | { kind: "automatic-speech-recognition"; pipe: AutomaticSpeechRecognitionPipeline }
  | { kind: "pipeline"; task: HfTask; pipe: GenericPipe };

let loaded: Loaded | null = null;
let loadedKey: string | null = null;
// The model id of the warm model, stored rather than parsed out of loadedKey:
// release() matches on the model alone (the caller doesn't know the task/dtype),
// and a string split of `${task}:${modelId}:${dtype}` is a trap waiting for the
// first id with a colon in it.
let loadedModelId: string | null = null;

// Cancellation is per-request. The running generate job owns its own stopping
// criteria; an interrupt that arrives while its job is still QUEUED lands here
// instead, because the abort signal fires once and is never re-sent — resetting
// a shared criteria on dequeue is what used to swallow it.
let running: { id: string; stopper: InterruptableStoppingCriteria } | null = null;
const interruptedIds = new Set<string>();

const post = (message: WorkerResponse) => self.postMessage(message);

let device: "webgpu" | "wasm" = "webgpu";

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

async function load(
  modelId: string,
  dtype: Dtype,
  task: HfTask,
  id: string
): Promise<Loaded> {
  const key = `${task}:${modelId}:${dtype}`;
  if (loaded && loadedKey === key) return loaded;

  // Fail fast: on WASM a 0.5B model runs at a few tokens/sec, which is
  // indistinguishable from a hang.
  if (device === "webgpu" && !("gpu" in navigator)) {
    // Don't name browsers to switch to. Every major one ships WebGPU now, so a
    // miss means an OUT OF DATE browser — and on iOS every browser is WebKit,
    // making "try Chrome" advice that cannot possibly work there.
    throw new Error(
      "This model needs WebGPU, which this browser doesn't support. Update your browser — on iPhone or iPad that means iOS 26 or later."
    );
  }

  // One warm model. Swapping tasks (chat → transcribe) evicts the old one
  // explicitly — holding both would double the GPU memory for no benefit, since
  // the user is doing one or the other.
  if (loaded) {
    await loaded.pipe.dispose();
    loaded = null;
    loadedKey = null;
    loadedModelId = null;
  }

  post({ type: "progress", id, text: "Loading model…" });

  // The callback fires per file and per chunk. Several files download in
  // parallel — an encoder-decoder ships two graphs — so track them as ONE total
  // rather than reporting each file's own percentage, which lurches backwards
  // when the second file starts.
  const received = new Map<string, number>();
  const expected = new Map<string, number>();
  const sum = (sizes: Map<string, number>) =>
    [...sizes.values()].reduce((bytes, size) => bytes + size, 0);
  let lastPercent = -1;

  const options = {
    device,
    // q4 by default: q4f16's fp16 accumulation degrades the KV cache on some
    // GPUs and the model degenerates into loops no matter the sampling.
    dtype: dtypeFor(task, dtype),
    progress_callback: (event: unknown) => {
      const p = event as {
        status?: string;
        progress?: number;
        file?: string;
        loaded?: number;
        total?: number;
      };

      if (p.status === "ready") {
        post({ type: "progress", id, text: "Preparing model (WebGPU)…" });
        return;
      }
      if (p.status !== "progress" || !p.file?.endsWith(".onnx")) return;
      if (typeof p.loaded !== "number" || !p.total) return;

      received.set(p.file, p.loaded);
      expected.set(p.file, p.total);

      const percent = Math.floor((sum(received) / sum(expected)) * 100);
      // Monotonic: a file that joins late dilutes the ratio, and a percentage
      // that walks backwards reads as a bug.
      if (percent <= lastPercent) return;
      lastPercent = percent;
      post({ type: "progress", id, text: `Downloading weights… ${percent}%` });
    },
  };

  if (task === "automatic-speech-recognition") {
    loaded = {
      kind: "automatic-speech-recognition",
      pipe: await pipeline("automatic-speech-recognition", modelId, options),
    };
  } else if (task === "text-generation") {
    loaded = {
      kind: "text-generation",
      pipe: await pipeline("text-generation", modelId, options),
    };
  } else {
    // Every other pipeline task, loaded generically. `pipeline()` is typed with
    // a literal-union first arg; a runtime-validated HfTask isn't narrowed to it,
    // so cast — the string is a real task name either way.
    const create = (device: "webgpu" | "wasm") =>
      pipeline(task as "object-detection", modelId, { ...options, device });
    let pipe;
    try {
      pipe = await create(device);
    } catch (error) {
      if (device !== "webgpu") throw error;
      // Some valid graphs can't be placed on the WebGPU provider: RT-DETR-style
      // detectors fail in ORT's partitioner ("Provider type for Cast node … is
      // not set"). Unlike chat, a one-shot vision model is fine on CPU, so retry
      // there rather than calling a working model broken. Weights are cached by
      // now, so the retry doesn't download again.
      if (!/can't create a session/i.test(String(error))) throw error;
      console.warn("[browser-model] WebGPU session failed, retrying on WASM", error);
      post({ type: "progress", id, text: "WebGPU couldn't run this model — using CPU…" });
      pipe = await create("wasm");
    }
    loaded = {
      kind: "pipeline",
      task,
      pipe: pipe as unknown as GenericPipe,
    };
  }

  loadedKey = key;
  loadedModelId = modelId;
  return loaded!;
}

/**
 * Whisper was trained on subtitles, so silence and background noise come back as
 * caption tags — "[BLANK_AUDIO]", "(upbeat music)" — rather than as nothing.
 * Speech doesn't produce brackets, so what's inside them is an artifact.
 */
function cleanTranscript(text: string): string {
  return text
    .replace(/[[(][^\])]*[\])]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function transcribe(request: Extract<WorkerRequest, { type: "transcribe" }>) {
  const { id, modelId, dtype, audio } = request;
  const loadStart = performance.now();
  const loaded = await load(modelId, dtype, "automatic-speech-recognition", id);
  const loadMs = performance.now() - loadStart;
  if (loaded.kind !== "automatic-speech-recognition") {
    throw new Error("Wrong model loaded.");
  }
  const model = loaded.pipe;

  post({ type: "progress", id, text: "Transcribing…" });

  const inferStart = performance.now();
  const output = await model(audio, {
    // Transcribe, never translate: the transcript has to come back in the
    // language it was spoken in. Left alone, Whisper will render French as
    // English and look like it worked.
    task: "transcribe",
    // Whisper only sees 30 seconds at a time; longer clips are windowed, with an
    // overlap so a word on a seam isn't cut in half.
    chunk_length_s: 30,
    stride_length_s: 5,
  });

  const inferenceMs = performance.now() - inferStart;
  post({ type: "stats", id, loadMs, tokensPerSecond: 0, inferenceMs });

  const text = Array.isArray(output)
    ? output.map((chunk) => chunk.text).join(" ")
    : output.text;

  const transcript = cleanTranscript(text ?? "");
  if (!transcript) throw new Error("No speech was found in that audio.");

  // One shot, not a stream — Whisper yields the whole transcript at once. The
  // transport still presents it as a stream, so everything downstream is blind
  // to the difference.
  post({ type: "token", id, delta: transcript });
  post({ type: "done", id });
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
  const raw = await loaded.pipe(...args, options);
  const inferenceMs = performance.now() - inferStart;

  // background-removal UNWRAPS a single-image call to a bare RawImage
  // (`return Array.isArray(images) ? result : result[0]` in the pipeline), and
  // Forge always calls with one image — but the descriptor promises an array, so
  // generated code reads result[0] and gets undefined. Re-wrap to make the
  // promised shape true. Done here rather than in the descriptor because this
  // also fixes playgrounds ALREADY generated against that promise; a descriptor
  // edit would only help future ones.
  const data =
    task === "background-removal" && !Array.isArray(raw) ? [raw] : raw;

  post({ type: "stats", id, loadMs, tokensPerSecond: 0, inferenceMs });
  post({ type: "result", id, data });
}

// Base / completion models ship a tokenizer with no chat template, so the
// text-generation pipeline's apply_chat_template() throws. Give those a neutral
// ChatML fallback so the model still answers instead of erroring out. Models
// that ship their own template keep it (the guard below only fills a blank).
const CHATML_FALLBACK =
  "{% for message in messages %}{{'<|im_start|>' + message['role'] + '\\n' + message['content'] + '<|im_end|>' + '\\n'}}{% endfor %}{% if add_generation_prompt %}{{'<|im_start|>assistant\\n'}}{% endif %}";

async function generate(request: Extract<WorkerRequest, { type: "generate" }>) {
  const { id, modelId, dtype, messages } = request;

  // Interrupted before it ever dequeued. Still answer `done`: the client's
  // promise settles on a terminal message, so skipping it would hang the caller.
  if (interruptedIds.delete(id)) {
    post({ type: "done", id });
    return;
  }

  // Registered before the await: loading a cold model takes tens of seconds, and
  // an interrupt arriving in that window must still stop the generation that
  // follows. A per-job criteria is never reset, so the flag survives the wait.
  const stopper = new InterruptableStoppingCriteria();
  running = { id, stopper };

  try {
    const loadStart = performance.now();
    const loaded = await load(modelId, dtype, "text-generation", id);
    const loadMs = performance.now() - loadStart;
    if (loaded.kind !== "text-generation") throw new Error("Wrong model loaded.");
    const model = loaded.pipe;

    // Fill a missing chat template so apply_chat_template() (invoked when the
    // pipeline is called with a messages array) doesn't throw on base models.
    const tokenizer = model.tokenizer as { chat_template?: string };
    if (!tokenizer.chat_template) {
      tokenizer.chat_template = CHATML_FALLBACK;
    }

    // Time generation from the FIRST token (excluding load) so tokens/sec is the
    // steady-state rate, not diluted by the cold-start compile.
    let genStart = 0;
    let tokens = 0;

    // The pipeline applies the tokenizer's own chat template to this.
    const streamer = new TextStreamer(model.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (delta: string) => {
        if (delta) {
          if (genStart === 0) genStart = performance.now();
          tokens++;
          post({ type: "token", id, delta });
        }
      },
    });

    // No system prompt: the server path doesn't add one either, and the
    // tokenizer's own chat template already establishes the assistant role.
    // Greedy decoding makes a small model loop, so sample — with a
    // repetition penalty — using the settings Qwen itself recommends.
    await model(messages, {
      max_new_tokens: 512,
      do_sample: true,
      temperature: 0.7,
      top_p: 0.8,
      top_k: 20,
      repetition_penalty: 1.1,
      streamer,
      stopping_criteria: stopper,
    });

    const genMs = genStart > 0 ? performance.now() - genStart : 0;
    post({
      type: "stats",
      id,
      loadMs,
      tokensPerSecond: genMs > 0 ? (tokens / genMs) * 1000 : 0,
      // Streamed generation has no single "run" to time — the rate above is the
      // meaningful figure.
      inferenceMs: 0,
    });
    post({ type: "done", id });
  } finally {
    running = null;
    interruptedIds.delete(id);
  }
}

/**
 * The command palette's tool-calling turn. Unlike generate() this is one-shot and
 * structured: the tokenizer renders the `tools` into the model's function-calling
 * format, the model emits a single call, and we hand back the raw model turn for
 * the main thread to parse. Parsing lives there, not here, so the call DSL can be
 * iterated on without touching the worker.
 */
async function route(request: Extract<WorkerRequest, { type: "route" }>) {
  const { id, modelId, dtype, messages, tools } = request;
  const loaded = await load(modelId, dtype, "text-generation", id);
  if (loaded.kind !== "text-generation") throw new Error("Wrong model loaded.");

  post({ type: "progress", id, text: "Interpreting…" });

  // transformers.js types don't surface apply_chat_template's `tools`/`return_dict`
  // options or the model's generate() cleanly on the pipeline; reach for them with
  // narrow local shapes rather than fighting the public types.
  const tokenizer = loaded.pipe.tokenizer as unknown as {
    apply_chat_template: (messages: unknown, options: unknown) => unknown;
    batch_decode: (sequences: unknown, options: unknown) => string[];
  };
  const model = loaded.pipe.model as unknown as {
    generate: (options: unknown) => Promise<unknown>;
  };

  // The tokenizer renders `tools` into FunctionGemma's <start_function_declaration>
  // blocks via the model's own chat template — we never hand-format them.
  const inputs = tokenizer.apply_chat_template(messages, {
    tools,
    add_generation_prompt: true,
    return_dict: true,
  }) as Record<string, unknown>;

  // Greedy: a routed command wants the single call the model is most sure of, not
  // sampled variety.
  const output = await model.generate({
    ...inputs,
    max_new_tokens: 256,
    do_sample: false,
  });

  // Keep special tokens: the call is fenced by <start_function_call> /
  // <end_function_call> and its string args by <escape>. Strip them and there is
  // nothing left to parse. Slice the model's turn off the tail (add_generation_prompt
  // ends the prompt with '<start_of_turn>model') rather than tensor-slicing the
  // prompt length — robust across transformers.js builds.
  const raw =
    tokenizer.batch_decode(output, { skip_special_tokens: false })[0] ?? "";
  const turn = raw.split("<start_of_turn>model").pop() ?? "";

  post({ type: "result", id, data: { text: turn } });
}

/**
 * Jobs run one at a time, in order.
 *
 * This worker is shared by chat and by dictation, and it holds ONE warm model —
 * so a job for another task disposes the current one. Running two at once would
 * mean disposing a model mid-generation: press the mic while a browser model is
 * still replying, and the transcribe request would pull the weights out from
 * under the reply. Serialising means a swap can only ever happen between jobs.
 */
/**
 * Drop the warm model if it's the one named. Queued like any other job: a
 * dispose() racing a running generation would pull the weights out from under
 * it, which is the hazard the queue exists to prevent.
 */
async function release(request: Extract<WorkerRequest, { type: "release" }>) {
  const { id, modelId } = request;
  if (loaded && loadedModelId === modelId) {
    await loaded.pipe.dispose();
    loaded = null;
    loadedKey = null;
    loadedModelId = null;
  }
  post({ type: "done", id });
}

let queue: Promise<void> = Promise.resolve();

self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  if (request.type === "configure") {
    device = request.device;
    return;
  }

  // Not queued: interrupting is what UNBLOCKS the running job, so it must not
  // wait behind it.
  if (request.type === "interrupt") {
    if (running?.id === request.id) running.stopper.interrupt();
    // Otherwise it's still queued (or already finished) — remember it, and
    // generate() will skip it when it dequeues. Only generate is interruptible;
    // a transcribe/run/preload id simply never matches and the entry is dropped
    // when its job completes.
    else interruptedIds.add(request.id);
    return;
  }

  queue = queue.then(async () => {
    try {
      switch (request.type) {
        case "preload":
          await load(request.modelId, request.dtype, request.task, request.id);
          post({ type: "done", id: request.id });
          break;
        case "release":
          await release(request);
          break;
        case "transcribe":
          await transcribe(request);
          break;
        case "run":
          await run(request);
          break;
        case "generate":
          await generate(request);
          break;
        case "route":
          await route(request);
          break;
      }
    } catch (error) {
      post({
        type: "error",
        id: request.id,
        message: friendlyError(error),
        // A WASM trap leaves ONNX Runtime's module corrupt, so every later
        // load fails the same way. And a failed load has already evicted the
        // warm model, so there's nothing to keep. Either way the caller should
        // start a fresh worker rather than poison the next download.
        fatal: error instanceof WebAssembly.RuntimeError || loaded === null,
      });
    }
  });
});

/**
 * Turns ONNX Runtime / WebGPU backend failures into a plain next step. These
 * aren't Forge bugs — they're facts about a given model on a given GPU — but the
 * raw C++ traces are unreadable. Known cases become "try a different model";
 * anything unrecognised passes through so we never mask a genuinely new failure.
 */
function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // The patterns below are broad ("can't create a session" covers a truncated
  // cached file as well as a bad export), so keep the raw trace findable.
  console.error("[browser-model]", error);

  // A valid model whose shader exceeds this GPU's per-stage storage-buffer cap.
  if (/storage\s*buffers|maxStorageBuffersPerShaderStage/i.test(message)) {
    return "This model is too complex for your GPU's WebGPU limits. Try a smaller model for this task.";
  }

  // The repo's config.json names no architecture, so transformers.js can't build it.
  if (/Unsupported model type: (null|undefined)/i.test(message)) {
    return "This model's config doesn't say what architecture it is, so it can't run in the browser. Try a different model for this task.";
  }

  // A malformed ONNX export the runtime refuses to load — fails for any device.
  if (
    /can't create a session|invalid model|InitializeStateFromModelFileGraphProto|Subgraph output/i.test(
      message
    )
  ) {
    return "This model couldn't be loaded — its ONNX file looks broken (a bad export). Try a different model for this task.";
  }

  // Out of GPU memory during load/compile.
  if (/out of memory|OOM|failed to allocate/i.test(message)) {
    return "Ran out of GPU memory for this model. Try a smaller model, or free up memory and reload.";
  }

  return message;
}
