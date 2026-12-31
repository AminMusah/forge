/// <reference lib="webworker" />
import type { InterruptableStoppingCriteria, ProgressInfo, Tensor, TextGenerationPipeline } from "@huggingface/transformers";

import { ForgeError, classify } from "@/lib/forge-error";
import { checkShape } from "@/lib/output-shape";
import { TASKS, playgroundContract } from "@/lib/tasks";

import type { ModelJob, ReleaseJob, WorkerRequest, WorkerResponse } from "./protocol";
import { forget, readInPieces } from "./prompt-pieces";
import { isLocalModel } from "./local-id";
import { transformers } from "./runtime";
import type { LoadSpec } from "./spec";
import { generationMeter, loadMeter, type LoadStats, type RunStats, type Work } from "./stats";
import { knowsWebGPU, watchForLostDevice, webgpuAdapter } from "./webgpu";

/**
 * Runs a Hugging Face model locally, on the user's GPU. Lives in a worker
 * because inference is a tight compute loop — on the main thread it would
 * freeze the tab for the whole reply, taking the stop button with it.
 *
 * One worker, one warm model: the weights are hundreds of MB and take tens of
 * seconds to compile, so loading them per chat would exhaust GPU memory. Adding
 * a task means adding its entry to lib/tasks.ts, nothing here.
 */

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

/** The warm model. */
interface Loaded {
  key: string;
  modelId: string;
  pipe: GenericPipe;
  hasRun: boolean;
}

let loaded: Loaded | null = null;

const deviceWasLost = watchForLostDevice();

// Cancellation is per-request. The running generate job owns its own stopping
// criteria; an interrupt that arrives while its job is still QUEUED lands here
// instead, because the abort signal fires once and is never re-sent — resetting
// a shared criteria on dequeue is what used to swallow it.
let running: { id: string; stopper: InterruptableStoppingCriteria } | null = null;
const interruptedIds = new Set<string>();

const post = (message: WorkerResponse) => self.postMessage(message);

// Jobs run one at a time, so this says which step the current job's failure
// came from.
let phase: "load" | "run" = "run";
let loadInProgress: ReturnType<typeof loadMeter> | null = null;

type Job<T extends ModelJob["type"]> = Extract<ModelJob, { type: T }>;

/** A job's model, and `stats()` to report what the job did with it. */
interface Ready {
  pipe: GenericPipe;
  stats(work: Work): RunStats;
}

function ready(model: Loaded, { dtype, device }: LoadSpec, load: LoadStats): Ready {
  return {
    pipe: model.pipe,
    stats(work) {
      if (work.kind === "load") return { load, device, dtype, ...work };
      const firstRun = !model.hasRun;
      model.hasRun = true;
      return { load, device, dtype, firstRun, ...work };
    },
  };
}

async function load({ spec, id, earlier }: ModelJob): Promise<Ready> {
  const { task, modelId, filesId, revision, dtype, device } = spec;
  const key = JSON.stringify([task, filesId, revision, dtype, device]);
  if (loaded?.key === key) return ready(loaded, spec, { source: "memory" });
  phase = "load";

  // Fail fast: on WASM a 0.5B model runs at a few tokens/sec, which is
  // indistinguishable from a hang.
  if (device === "webgpu" && !(await webgpuAdapter())) {
    throw knowsWebGPU()
      ? new ForgeError("gpu-withheld", "navigator.gpu.requestAdapter() returned no adapter")
      : new ForgeError("no-webgpu", "navigator.gpu is missing");
  }

  // One warm model. Swapping tasks (chat → transcribe) evicts the old one
  // explicitly — holding both would double the GPU memory for no benefit, since
  // the user is doing one or the other.
  if (loaded) {
    await loaded.pipe.dispose();
    loaded = null;
  }

  post({ type: "progress", id, text: earlier ? "WebGPU couldn't run this model — using CPU…" : "Loading model…" });

  const { ModelRegistry, pipeline, env } = await transformers();
  // Only the user has these files, so say they are gone rather than what the library says of a missing one.
  if (isLocalModel(modelId) && !(await ModelRegistry.get_file_metadata(filesId, "config.json")).exists) throw new ForgeError("files-gone");
  const meter = loadMeter(earlier);
  loadInProgress = meter;
  let lastPercent = -1;
  let served = false;

  const options = {
    device,
    dtype,
    revision,
    progress_callback: (event: ProgressInfo) => {
      if (event.status === "ready") {
        post({ type: "progress", id, text: `Preparing model (${device === "webgpu" ? "WebGPU" : "CPU"})…` });
        return;
      }
      if (event.status === "done") {
        meter.fileReady();
        if (!served && !isLocalModel(modelId)) post({ type: "served", id });
        served = true;
      }
      // The library sizes every file before it downloads any, so this total is
      // complete from the first event. Summing the per-file events instead counts
      // only files that have started, and the small ones finish before the weights
      // do: that sum reads 100% for the whole download.
      if (event.status !== "progress_total") return;
      const percent = Math.floor(event.progress);
      // Monotonic: a file the library couldn't size joins late and dilutes the
      // ratio, and a percentage that walks backwards reads as a bug.
      if (percent <= lastPercent) return;
      lastPercent = percent;
      post({ type: "progress", id, text: `Downloading weights… ${percent}%` });
    },
  };

  // The library's events look the same for a cached file and a downloaded one, so
  // watch what it fetches. Its one-byte range requests only size files.
  const libraryFetch = env.fetch;
  const hub = new URL(env.remoteHost).origin;
  env.fetch = async (input, init) => {
    const response = await libraryFetch(input, init);
    if (response.ok && !new Headers(init?.headers).has("range")) {
      meter.fetched(new URL(input).origin === hub ? "model" : "runtime");
    }
    return response;
  };

  // `pipeline()` is typed with a literal-union first arg; an HfTask isn't
  // narrowed to it, so cast. The string is a real task name either way.
  // pipeline() 4.2.0 passes `revision` on to what it loads, but lists and sizes
  // the files at main, so the address itself has to name the commit.
  const latest = env.remotePathTemplate;
  if (revision) env.remotePathTemplate = latest.replace("{revision}", revision);
  let pipe;
  try {
    pipe = await pipeline(task as "object-detection", filesId, options);
  } finally {
    env.remotePathTemplate = latest;
    env.fetch = libraryFetch;
  }
  const loadStats = meter.stats();
  loaded = { key, modelId, pipe: pipe as unknown as GenericPipe, hasRun: false };
  phase = "run";
  return ready(loaded, spec, loadStats);
}

/** `options` without what this model refuses: a Whisper that only knows English fails when told a task or a language, and does the right one untold. */
function acceptedBy(pipe: unknown, options: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { config, generation_config } = (pipe as { model: { config?: { model_type?: string }; generation_config?: { is_multilingual?: boolean } | null } }).model;
  const refused = config?.model_type === "whisper" && !generation_config?.is_multilingual ? ["task", "language"] : [];
  return Object.fromEntries(Object.entries(options).filter(([name]) => !refused.includes(name)));
}

async function transcribe(request: Job<"transcribe">) {
  const { id, spec, audio } = request;
  const { pipe, stats } = await load(request);
  // Dictation and the ASR playground transcribe the same way.
  const { runDefaults, adaptOutput } = TASKS["automatic-speech-recognition"].playground;

  post({ type: "progress", id, text: "Transcribing…" });

  const inferStart = performance.now();
  const output = await pipe(audio, acceptedBy(pipe, runDefaults));
  const inferenceMs = performance.now() - inferStart;

  const transcript = adaptOutput(output).text;
  if (!transcript) throw new ForgeError("no-speech");
  post({ type: "stats", id, stats: stats({ kind: "inference", inferenceMs }) });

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
async function run(request: Job<"run">) {
  const { id, spec, input } = request;
  const contract = playgroundContract(spec.task);
  const { pipe, stats } = await load(request);

  post({ type: "progress", id, text: "Running…" });

  // RawImage handles a data URL in-worker (no main-thread decode). Audio was
  // decoded to samples by the bridge. Text passes straight through.
  const { RawImage } = await transformers();
  const image = input.image
    ? await RawImage.fromURL(input.image).catch((error: unknown) => {
        throw new ForgeError("unreadable-image", String(error));
      })
    : undefined;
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
  const options = acceptedBy(pipe, {
    ...contract.runDefaults,
    ...Object.fromEntries(Object.entries(input.options ?? {}).filter(([, value]) => value !== undefined)),
  });

  // Time the inference ONLY — image decoding and argument shuffling above are
  // input prep, and folding them in would flatter or blame the model for work it
  // didn't do.
  const inferStart = performance.now();
  const raw = await pipe(...args, options);
  const inferenceMs = performance.now() - inferStart;

  const data = contract.adaptOutput ? contract.adaptOutput(raw) : raw;
  const problems = checkShape(contract.shape, data);
  if (problems.length) {
    throw new ForgeError(
      "output-contract",
      `The ${spec.task} output didn't match what the playground was promised: ${problems.slice(0, 3).join("; ")}`
    );
  }

  post({ type: "stats", id, stats: stats({ kind: "inference", inferenceMs }) });
  post({ type: "result", id, data });
}

// Base / completion models ship a tokenizer with no chat template, so the
// text-generation pipeline's apply_chat_template() throws. Give those a neutral
// ChatML fallback so the model still answers instead of erroring out. Models
// that ship their own template keep it (the guard below only fills a blank).
const CHATML_FALLBACK =
  "{% for message in messages %}{{'<|im_start|>' + message['role'] + '\\n' + message['content'] + '<|im_end|>' + '\\n'}}{% endfor %}{% if add_generation_prompt %}{{'<|im_start|>assistant\\n'}}{% endif %}";

async function generate(request: Job<"generate">) {
  const { id, spec, messages, exactNewTokens } = request;
  const { InterruptableStoppingCriteria, TextStreamer } = await transformers();

  // Interrupted before it ever dequeued. Still answer `done`: the client listens
  // until a job's terminal message.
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
    const { pipe, stats } = await load(request);
    const model = pipe as unknown as TextGenerationPipeline;
    // Stopping criteria run after a step, so an already stopped reply would still cost its prompt and a token.
    if (stopper.interrupted) {
      post({ type: "done", id });
      return;
    }

    // Fill a missing chat template so apply_chat_template() (invoked when the
    // pipeline is called with a messages array) doesn't throw on base models.
    const tokenizer = model.tokenizer as { chat_template?: string };
    if (!tokenizer.chat_template) {
      tokenizer.chat_template = CHATML_FALLBACK;
    }

    // Counts ids, not the text callbacks below: a callback can carry several
    // ids, and an id that shows no text gets none.
    class MeteredStreamer extends TextStreamer {
      override put(ids: bigint[][]) {
        meter.put(ids);
        super.put(ids);
      }
    }
    const meter = generationMeter();
    const streamer = new MeteredStreamer(model.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (delta: string) => {
        if (delta) post({ type: "token", id, delta });
      },
    });

    // No system prompt: the server path doesn't add one either, and the
    // tokenizer's own chat template already establishes the assistant role.
    // Greedy decoding makes a small model loop, so sample — with a
    // repetition penalty — using the settings Qwen itself recommends.
    const decoding =
      exactNewTokens === undefined
        ? { max_new_tokens: 512, do_sample: true, temperature: 0.7, top_p: 0.8, top_k: 20, repetition_penalty: 1.1 }
        : // The penalty is spelled out because a model's own generation_config can set one.
          { min_new_tokens: exactNewTokens, max_new_tokens: exactNewTokens, do_sample: false, repetition_penalty: 1 };

    // What the pipeline does with messages, done here because a long prompt needs its tokens first.
    const prompt = model.tokenizer.apply_chat_template(messages, { add_generation_prompt: true, return_dict: true, truncation: true }) as { input_ids: Tensor };
    meter.promptReady(prompt.input_ids.dims[1]);
    const past = await readInPieces(model.model, prompt, () => stopper.interrupted);
    try {
      if (!stopper.interrupted) {
        await model.model.generate({ ...prompt, ...decoding, ...(past && { past_key_values: past }), streamer, stopping_criteria: stopper });
      }
    } finally {
      await forget(past);
    }

    const work = meter.stats();
    if (work) post({ type: "stats", id, stats: stats(work) });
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
async function route(request: Job<"route">) {
  const { id, spec, messages, tools } = request;
  const { pipe: warm, stats } = await load(request);
  const pipe = warm as unknown as TextGenerationPipeline;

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
  const inferStart = performance.now();
  const output = await model.generate({
    ...inputs,
    max_new_tokens: 256,
    do_sample: false,
  });
  const inferenceMs = performance.now() - inferStart;

  // Keep special tokens: the call is fenced by <start_function_call> /
  // <end_function_call> and its string args by <escape>. Strip them and there is
  // nothing left to parse. Slice the model's turn off the tail (add_generation_prompt
  // ends the prompt with '<start_of_turn>model') rather than tensor-slicing the
  // prompt length — robust across transformers.js builds.
  const raw =
    tokenizer.batch_decode(output, { skip_special_tokens: false })[0] ?? "";
  const turn = raw.split("<start_of_turn>model").pop() ?? "";

  post({ type: "stats", id, stats: stats({ kind: "inference", inferenceMs }) });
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
async function release(request: ReleaseJob) {
  const { id, modelId } = request;
  if (loaded?.modelId === modelId) {
    await loaded.pipe.dispose();
    loaded = null;
  }
  post({ type: "done", id });
}

async function preload(request: Job<"preload">) {
  const { id } = request;
  const { stats } = await load(request);
  post({ type: "stats", id, stats: stats({ kind: "load" }) });
  post({ type: "done", id });
}

/**
 * transformers.js 4.2.0 chains every session run on one promise, as it chains
 * creating them (backends/onnx.js), so after one run rejects all later ones in
 * this worker reject with the same error. A trap also corrupts ONNX Runtime, and
 * a failed load has already evicted the warm model. Only a failure Forge itself
 * found, with the model loaded, leaves something worth keeping.
 */
function postFailure(id: string, error: unknown): void {
  // The copy the user sees is chosen from the code, and the patterns are
  // broad, so keep the raw trace findable.
  console.error("[browser-model]", error);
  const failure = classify(error, "ort");
  const { code, detail } = failure.code === "unknown" && deviceWasLost() ? new ForgeError("gpu-lost", failure.detail) : failure;
  const reusable = phase === "run" && error instanceof ForgeError;
  post({ type: "error", id, code, phase, detail, reusable, failedLoad: phase === "load" ? loadInProgress?.failed() : undefined });
}

let queue: Promise<void> = Promise.resolve();

self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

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
    loadInProgress = null;
    try {
      switch (request.type) {
        case "preload":
          await preload(request);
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
      postFailure(request.id, error);
    }
  });
});
