import type { LoadSpec } from "./spec";

export type WorkerRequest =
  | { type: "generate"; id: string; spec: LoadSpec; messages: ChatTurn[] }
  // Audio arrives already decoded to 16kHz mono: decodeAudioData lives on
  // AudioContext, which a worker doesn't have.
  | { type: "transcribe"; id: string; spec: LoadSpec; audio: Float32Array }
  // The generic primitive behind the playground: run any pipeline task and hand
  // back the output its task's Shape promises.
  | { type: "run"; id: string; spec: LoadSpec; input: RunInput }
  // The command palette's tool-calling turn: one shot, decoded WITH special
  // tokens, because the model's call is delimited by them.
  | { type: "route"; id: string; spec: LoadSpec; messages: RouteTurn[]; tools: unknown[] }
  // Download and compile ahead of time, so the first message streams at once.
  | { type: "preload"; id: string; spec: LoadSpec }
  // Drop the warm model if it is this one. The caller (removing a download)
  // knows the model, not the task/dtype it happens to be warm under.
  | { type: "release"; id: string; modelId: string }
  // Names the request it cancels: the worker is shared by chat, dictation and
  // every playground run.
  | { type: "interrupt"; id: string }
  // Sent once, before any job, by a development build whose page asked for
  // ?forge-device=wasm (see getWorker). Never sent in production.
  | { type: "configure"; device: "wasm" };

/** What a generic run feeds the model. The worker arranges positional args from which of these are present. */
export interface RunInput {
  /** A data URL; the worker decodes it to a RawImage. */
  image?: string;
  /** A data URL the iframe passes. The bridge decodes it to `audioSamples`. */
  audio?: string;
  /** 16kHz mono samples the bridge decoded from `audio`. */
  audioSamples?: Float32Array;
  text?: string;
  /** Candidate labels for zero-shot tasks: the pipeline's 2nd positional arg. */
  labels?: string[];
  /** Context passage for question-answering: the pipeline's 2nd positional arg. */
  context?: string;
  /** Passed straight through to the pipeline (e.g. object-detection `threshold`). */
  options?: Record<string, unknown>;
}

/**
 * Perf signals for one job. loadMs is ~0 when the model was already warm. A
 * classifier emits no tokens and a chat model has no single "run", so whichever
 * of the other two doesn't apply is 0.
 */
export interface RunStats {
  loadMs: number;
  tokensPerSecond: number;
  inferenceMs: number;
}

/**
 * Why a job failed, decided where it was thrown. User copy comes from
 * failureMessage() on the main thread. `output-contract`: a run's output broke
 * its task's Shape in lib/tasks.ts.
 */
export type WorkerFailureCode =
  | "output-contract"
  | "no-webgpu"
  | "gpu-limits"
  | "no-architecture"
  | "bad-export"
  | "out-of-memory"
  | "runtime-trap"
  | "unknown";

export type WorkerResponse =
  | { type: "progress"; id: string; text: string }
  | { type: "token"; id: string; delta: string }
  | ({ type: "stats"; id: string } & RunStats)
  | { type: "done"; id: string }
  | { type: "result"; id: string; data: unknown }
  | { type: "error"; id: string; code: WorkerFailureCode; phase: "load" | "run"; detail: string };

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** A turn in a tool-calling exchange. The palette sends one user turn today. */
export interface RouteTurn {
  role: "user" | "assistant" | "tool";
  content?: string;
  tool_calls?: unknown[];
}
