/// <reference lib="webworker" />
import type { InterruptableStoppingCriteria, TextGenerationPipeline } from "@huggingface/transformers";

import { checkShape } from "@/lib/output-shape";
import { TASKS, playgroundContract, taskSpec } from "@/lib/tasks";

import type { WorkerFailureCode, WorkerRequest, WorkerResponse } from "./protocol";
import { transformers } from "./runtime";
import type { LoadSpec } from "./spec";
import { webgpuAdapter } from "./webgpu";

/**
 * Runs a Hugging Face model locally, on the user's GPU. Lives in a worker
 * because inference is a tight compute loop — on the main thread it would
 * freeze the tab for the whole reply, taking the stop button with it.
 *
 * One worker, one warm model: the weights are hundreds of MB and take tens of
 * seconds to compile, so loading them per chat would exhaust GPU memory. Adding
 * a task means adding its entry to lib/tasks.ts, nothing here.
 */

/** A failure whose code is known where it is thrown. */
class Failure extends Error {
  constructor(
    readonly code: WorkerFailureCode,
    message: string
  ) {
    super(message);
  }
}

/**
 * ONNX Runtime and WebGPU only report failures as text. These are facts about a
 * model on a given GPU, not Forge bugs. Anything unmatched stays "unknown" and
 * its text reaches the user, so a new failure is never masked.
 */
const FAILURE_PATTERNS: [WorkerFailureCode, RegExp][] = [
  // A valid model whose shader exceeds this GPU's per-stage storage-buffer cap.
  ["gpu-limits", /storage\s*buffers|maxStorageBuffersPerShaderStage/i],
  // The repo's config.json names no architecture, so transformers.js can't build it.
  ["no-architecture", /Unsupported model type: (null|undefined)/i],
  // A malformed ONNX export the runtime refuses to load, on any device.
  ["bad-export", /can't create a session|invalid model|InitializeStateFromModelFileGraphProto|Subgraph output/i],
  ["out-of-memory", /out of memory|OOM|failed to allocate/i],
];

function classify(error: unknown): WorkerFailureCode {
  if (error instanceof Failure) return error.code;
  // A WASM trap leaves ONNX Runtime's module corrupt, so every later load in
  // this worker would fail the same way.
  if (error instanceof WebAssembly.RuntimeError) return "runtime-trap";
  const message = error instanceof Error ? error.message : String(error);
  return FAILURE_PATTERNS.find(([, pattern]) => pattern.test(message))?.[0] ?? "unknown";
}

/**
 * Any loaded pipeline. Typed as a callable with dispose() rather than `any`, so
 * the generic run() and the eviction path stay honest. A caller that needs a
 * pipeline's own API (chat's tokenizer) casts: load() keys the warm model by
 * task, so the pipe it returns is always that task's.
 */
type GenericPipe = {
  // Variadic: single-input tasks call (input, options); multi-input ones call
  // (primary, secondary, options) — run() arranges the args.
  (...args: unknown[]): Promise<unknown>;
  dispose(): Promise<void>;
};

let loaded: GenericPipe | null = null;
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

// Jobs run one at a time, so this says which step the current job's failure
// came from. A failed load has already evicted the warm model, so the client
// starts a fresh worker rather than reuse this one.
let phase: "load" | "run" = "run";

async function load({ task, modelId, dtype }: LoadSpec, id: string): Promise<GenericPipe> {
  const key = JSON.stringify([task, modelId, dtype]);
  if (loaded && loadedKey === key) return loaded;
  phase = "load";

  // Fail fast: on WASM a 0.5B model runs at a few tokens/sec, which is
  // indistinguishable from a hang.
  if (device === "webgpu" && !(await webgpuAdapter())) {
    throw new Failure("no-webgpu", "navigator.gpu.requestAdapter() returned no adapter");
  }

  // One warm model. Swapping tasks (chat → transcribe) evicts the old one
  // explicitly — holding both would double the GPU memory for no benefit, since
  // the user is doing one or the other.
  if (loaded) {
    await loaded.dispose();
    loaded = null;
    loadedKey = null;
    loadedModelId = null;
  }

  post({ type: "progress", id, text: "Loading model…" });

  // The callback fires per file and per chunk, and files download in parallel
  // (an encoder-decoder ships two graphs, a large model external-data chunks),
  // so track them as ONE total rather than each file's own percentage, which
  // lurches backwards when the next file starts.
  const received = new Map<string, number>();
  const expected = new Map<string, number>();
  const sum = (sizes: Map<string, number>) =>
    [...sizes.values()].reduce((bytes, size) => bytes + size, 0);
  let lastPercent = -1;

  const options = {
    device,
    dtype,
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
      if (p.status !== "progress" || !p.file) return;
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

  const { pipeline } = await transformers();
  // `pipeline()` is typed with a literal-union first arg; an HfTask isn't
  // narrowed to it, so cast. The string is a real task name either way.
  const create = (device: "webgpu" | "wasm") =>
    pipeline(task as "object-detection", modelId, { ...options, device });
  let pipe;
  try {
    pipe = await create(device);
  } catch (error) {
    if (device !== "webgpu" || taskSpec(task).surface !== "playground") throw error;
    // Some valid graphs can't be placed on the WebGPU provider: RT-DETR-style
    // detectors fail in ORT's partitioner ("Provider type for Cast node … is
    // not set"). Unlike chat, a one-shot playground model is fine on CPU, so
    // retry there rather than calling a working model broken. Weights are cached
    // by now, so the retry doesn't download again.
    if (!/can't create a session/i.test(String(error))) throw error;
    console.warn("[browser-model] WebGPU session failed, retrying on WASM", error);
    post({ type: "progress", id, text: "WebGPU couldn't run this model — using CPU…" });
    pipe = await create("wasm");
  }
  loaded = pipe as unknown as GenericPipe;
  loadedKey = key;
  loadedModelId = modelId;
  phase = "run";
  return loaded;
}

async function transcribe(request: Extract<WorkerRequest, { type: "transcribe" }>) {
  const { id, spec, audio } = request;
  const loadStart = performance.now();
  const pipe = await load(spec, id);
  const loadMs = performance.now() - loadStart;
  // Dictation and the ASR playground transcribe the same way.
  const { runDefaults, adaptOutput } = TASKS["automatic-speech-recognition"].playground;

  post({ type: "progress", id, text: "Transcribing…" });

  const inferStart = performance.now();
  const output = await pipe(audio, runDefaults);
  const inferenceMs = performance.now() - inferStart;
  post({ type: "stats", id, loadMs, tokensPerSecond: 0, inferenceMs });

  const transcript = adaptOutput(output).text;
  if (!transcript) throw new Error("No speech was found in that audio.");

  // One shot, not a stream — Whisper yields the whole transcript at once. The
  // transport still presents it as a stream, so everything downstream is blind
  // to the difference.
  post({ type: "token", id, delta: transcript });
  post({ type: "done", id });
}

/**
 * The generic inference primitive. Runs any playground task and returns the
 * output its Shape promises the generated UI. Per-task behaviour comes from the
 * task's contract in lib/tasks.ts; decoding the input and calling the pipe is
 * uniform.
 */
async function run(request: Extract<WorkerRequest, { type: "run" }>) {
  const { id, spec, input } = request;
  const contract = playgroundContract(spec.task);
  const loadStart = performance.now();
  const pipe = await load(spec, id);
  const loadMs = performance.now() - loadStart;

  post({ type: "progress", id, text: "Running…" });

  // RawImage handles a data URL in-worker (no main-thread decode). Audio was
  // decoded to samples by the bridge. Text passes straight through.
  const { RawImage } = await transformers();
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
  if (problems.length) {
    throw new Failure(
      "output-contract",
      `The ${spec.task} output didn't match what the playground was promised: ${problems.slice(0, 3).join("; ")}`
    );
  }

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
  const { id, spec, messages } = request;
  const { InterruptableStoppingCriteria, TextStreamer } = await transformers();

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
    const model = (await load(spec, id)) as unknown as TextGenerationPipeline;
    const loadMs = performance.now() - loadStart;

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
  const { id, spec, messages, tools } = request;
  const pipe = (await load(spec, id)) as unknown as TextGenerationPipeline;

  post({ type: "progress", id, text: "Interpreting…" });

  // transformers.js types don't surface apply_chat_template's `tools`/`return_dict`
  // options or the model's generate() cleanly on the pipeline; reach for them with
  // narrow local shapes rather than fighting the public types.
  const tokenizer = pipe.tokenizer as unknown as {
    apply_chat_template: (messages: unknown, options: unknown) => unknown;
    batch_decode: (sequences: unknown, options: unknown) => string[];
  };
  const model = pipe.model as unknown as {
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

  post({ type: "result", id, data: turn });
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
    await loaded.dispose();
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
    phase = "run";
    try {
      switch (request.type) {
        case "preload":
          await load(request.spec, request.id);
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
      // The copy the user sees is chosen from the code, and the patterns are
      // broad, so keep the raw trace findable.
      console.error("[browser-model]", error);
      post({
        type: "error",
        id: request.id,
        code: classify(error),
        phase,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });
});
