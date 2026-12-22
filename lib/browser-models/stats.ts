import type { DtypePlan } from "./spec";

/**
 * What one finished job measured, in milliseconds on the worker's clock. The
 * worker reports it once, after the job succeeded. A value that wasn't or
 * couldn't be measured is null, never 0. Time spent queued behind another job
 * is in none of these numbers.
 */
export type RunStats = {
  load: LoadStats;
  /**
   * What the model's sessions were created on. "wasm" means the CPU, which a
   * model gets after WebGPU refused its graph. ONNX Runtime can still place
   * operators WebGPU lacks on the CPU inside a "webgpu" session, and doesn't say so.
   */
  device: Device;
  /** The quantization that ran: one for every graph, or one per graph. */
  dtype: DtypePlan;
} & (
  | { kind: "load" }
  | ((GenerationStats | InferenceStats) & {
      /** The first run since the model loaded. WebGPU compiles its shaders then, so it is slower than the model's own speed. */
      firstRun: boolean;
    })
);

/** What a job did once it had its model. */
export type Work = { kind: "load" } | GenerationStats | InferenceStats;

export const DEVICES = ["webgpu", "wasm"] as const;

export type Device = (typeof DEVICES)[number];

/** How the job got its model. */
export type LoadStats =
  /** Already loaded by an earlier job, possibly one this job queued behind. */
  | { source: "memory" }
  | {
      /** "download" when at least one of the model's files wasn't in Forge's model cache, "cache" when all of them were. */
      source: "cache" | "download";
      /** From asking transformers.js for the pipeline to having it. After WebGPU refused the model, from the first time it was asked. */
      ms: number;
      /**
       * The two parts of `ms`, split when the last file is in memory: getting the
       * files (network or cache, and writing new ones to the cache), then creating
       * the sessions. A model with several graphs creates some sessions while others
       * still arrive, and that counts as files. Null when the parts can't be told
       * apart: ONNX Runtime itself was downloaded during the load, or WebGPU failed
       * and WASM retried.
       */
      phases: { filesMs: number; sessionMs: number } | null;
    };

/** One streamed reply. Every count is of token ids, not of the text chunks they decode to. */
export interface GenerationStats {
  kind: "generation";
  /** Ids given to the model: the conversation after its chat template, special tokens included. */
  promptTokens: number;
  /** Ids the model produced, including the end-of-sequence id and others that show no text. */
  newTokens: number;
  /** From handing the loaded model the messages to its first id: templating, tokenizing and prefill. */
  ttftMs: number;
  /** promptTokens / time from the tokenized prompt to the first id. */
  prefillTokensPerSecond: number | null;
  /** (newTokens - 1) / time from the first id to the last. Null for a one-token reply. */
  decodeTokensPerSecond: number | null;
}

/**
 * One call to the pipeline: its own pre- and post-processing plus the sessions.
 * Decoding the user's file and checking the output are not in it.
 */
export interface InferenceStats {
  kind: "inference";
  inferenceMs: number;
}

function perSecond(count: number, ms: number): number | null {
  return count > 0 && ms > 0 ? (count / ms) * 1000 : null;
}

/**
 * Measures one generation from what transformers.js hands its streamer: the
 * prompt's ids once, then each step's id as it is sampled. Make it just before
 * calling the model.
 */
export function generationMeter(now: () => number = () => performance.now()) {
  const startedAt = now();
  let prompt: { tokens: number; at: number } | null = null;
  let promptPassed = false;
  let firstAt = 0;
  let lastAt = 0;
  let newTokens = 0;

  return {
    /** The prompt is tokenized and the model starts on it. A prompt read in pieces reaches the streamer only before its last one. */
    promptReady(tokens: number): void {
      prompt = { tokens, at: now() };
    },
    put([ids]: bigint[][]): void {
      const at = now();
      if (!promptPassed) {
        promptPassed = true;
        prompt ??= { tokens: ids.length, at };
        return;
      }
      if (newTokens === 0) firstAt = at;
      lastAt = at;
      newTokens += ids.length;
    },
    /** Null when the model produced nothing. */
    stats(): GenerationStats | null {
      if (!prompt || newTokens === 0) return null;
      return {
        kind: "generation",
        promptTokens: prompt.tokens,
        newTokens,
        ttftMs: firstAt - startedAt,
        prefillTokensPerSecond: perSecond(prompt.tokens, firstAt - prompt.at),
        decodeTokensPerSecond: perSecond(newTokens - 1, lastAt - firstAt),
      };
    },
  };
}

/** A load WebGPU refused, handed to the fresh worker that retries it on the CPU. */
export interface FailedLoad {
  /** In epoch ms: each worker's performance.now() starts at 0. */
  startedAt: number;
  source: "cache" | "download";
}

const epochNow = () => performance.timeOrigin + performance.now();

/** Measures one load, on top of the `earlier` one it retries. Make it just before asking transformers.js for the pipeline. */
export function loadMeter(earlier?: FailedLoad, now: () => number = epochNow) {
  const startedAt = earlier?.startedAt ?? now();
  let lastFileAt: number | null = null;
  let downloaded = earlier?.source === "download";
  let separable = !earlier;
  const source = () => (downloaded ? "download" : "cache");

  return {
    /** One of the model's files is in memory. */
    fileReady(): void {
      lastFileAt = now();
    },
    /** A whole file came over the network rather than from the cache. */
    fetched(file: "model" | "runtime"): void {
      if (file === "model") downloaded = true;
      else separable = false;
    },
    failed(): FailedLoad {
      return { startedAt, source: source() };
    },
    /** The pipeline is ready. */
    stats(): LoadStats {
      const readyAt = now();
      return {
        source: source(),
        ms: readyAt - startedAt,
        phases: separable && lastFileAt !== null ? { filesMs: lastFileAt - startedAt, sessionMs: readyAt - lastFileAt } : null,
      };
    },
  };
}
