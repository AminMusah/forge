import type { FailureCode } from "@/lib/forge-error";

import type { LoadSpec } from "./spec";
import type { FailedLoad, RunStats } from "./stats";

export type WorkerRequest =
  | WorkerJob
  // Names the request it cancels: the worker is shared by chat, dictation and
  // every playground run.
  | { type: "interrupt"; id: string };

/** Queued, and answered by exactly one of done, result or error. */
export type WorkerJob = ModelJob | ReleaseJob;

/** `earlier` is the job's load that WebGPU refused, in the worker this one replaced. */
export type ModelJob = { id: string; spec: LoadSpec; earlier?: FailedLoad } & (
  | { type: "generate"; messages: ChatTurn[]; exactNewTokens?: number }
  // Audio arrives already decoded to 16kHz mono: decodeAudioData lives on
  // AudioContext, which a worker doesn't have.
  | { type: "transcribe"; audio: Float32Array }
  // The generic primitive behind the playground: run any pipeline task and hand
  // back the output its task's Shape promises.
  | { type: "run"; input: RunInput }
  // The command palette's tool-calling turn: one shot, decoded WITH special
  // tokens, because the model's call is delimited by them.
  | { type: "route"; messages: RouteTurn[]; tools: unknown[] }
  // Download and compile ahead of time, so the first message streams at once.
  | { type: "preload" }
);

/**
 * Drop the warm model if it is this one. The caller (removing a download) knows
 * the model, not the task/dtype it happens to be warm under.
 */
export type ReleaseJob = { type: "release"; id: string; modelId: string };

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

export type WorkerResponse =
  | { type: "progress"; id: string; text: string }
  | { type: "token"; id: string; delta: string }
  // The Hub, or the browser's cache of it, gave the worker a file of this job's
  // model. The worker asks without credentials, so the model is public.
  | { type: "served"; id: string }
  | { type: "stats"; id: string; stats: RunStats }
  | { type: "done"; id: string }
  | { type: "result"; id: string; data: unknown }
  // The main thread turns this back into a ForgeError and picks the copy.
  // `reusable` says whether this worker can take another job (see postFailure() in worker.ts).
  | { type: "error"; id: string; code: FailureCode; phase: "load" | "run"; detail: string; reusable: boolean; failedLoad?: FailedLoad };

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
