import { deviceOverride } from "@/lib/deployment/client";
import { ForgeError, type FailureCode } from "@/lib/forge-error";
import { DETACHED } from "@/lib/lifetime";
import { taskSpec } from "@/lib/tasks";

import type { ChatTurn, ModelJob, ReleaseJob, RouteTurn, RunInput, WorkerRequest, WorkerResponse } from "./protocol";
import type { RunRecord } from "./run-record";
import type { LoadSpec } from "./spec";
import type { FailedLoad, RunStats } from "./stats";

/** How one job on a model ended. */
export interface JobReport {
  /** As the worker last got it, so `device` is where the job ran or failed. */
  spec: LoadSpec;
  /**
   * The Hub, or the browser's cache of it, served the model to a request that
   * carried no credentials. Without that, the id may be private, or not a model
   * at all: the command palette loads whatever id the user types. A model opened
   * from the user's own files never is.
   */
  isPublic: boolean;
  /** A person using Forge, or one step of a standard run, whose owner records the whole. */
  origin: RunRecord["origin"];
  outcome:
    /** `stats` is null when the model produced nothing to measure. */
    | { result: "worked"; stats: RunStats | null }
    | { result: "failed"; phase: "load" | "run"; code: FailureCode }
    /** Stopped by its owner, and the worker is done with it. */
    | { result: "stopped" };
}

const jobListeners = new Set<(report: JobReport) => void>();

/**
 * Hears how every job on a model ended, once each. A job that never ran (stopped
 * in the queue of a worker that was replaced) is not reported.
 */
export function subscribeJobs(listener: (report: JobReport) => void): () => void {
  jobListeners.add(listener);
  return () => jobListeners.delete(listener);
}

const useListeners = new Set<() => void>();

/** Hears each time the app hands the worker anything but a step of a standard run, just before it does. */
export function subscribeUse(listener: () => void): () => void {
  useListeners.add(listener);
  return () => useListeners.delete(listener);
}

const publicModels = new Set<string>();

/** One worker, one warm model — see worker.ts. */
let worker: Worker | null = null;

/** In-flight requests by id, each with a way to re-post itself to a new worker. */
const pending = new Map<string, () => void>();

/**
 * Replace a worker a failed job left unusable. Without this, one model that
 * fails fails every one after it until the tab is reloaded. Jobs run
 * one at a time, so everything still pending was queued behind the failure and
 * never started, except a load WebGPU refused, which is first in line to be
 * retried: re-post it all, in order, to the fresh worker.
 */
function restartWorker(): void {
  terminateWorker();
  for (const resend of [...pending.values()]) resend();
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });
  }
  return worker;
}

/** Read once: a click inside the app drops the query it comes from. */
const forcedDevice = typeof window === "undefined" ? undefined : deviceOverride();

/** The loads WebGPU refused in this tab. Their later jobs go straight to the CPU instead of failing on WebGPU again. */
const refusedByWebGPU = new Set<string>();
const loadKey = ({ task, filesId, revision, dtype }: LoadSpec) => JSON.stringify([task, filesId, revision, dtype]);

function placed(spec: LoadSpec): LoadSpec {
  const device = forcedDevice ?? (refusedByWebGPU.has(loadKey(spec)) ? "wasm" : undefined);
  return device ? { ...spec, device } : spec;
}

/**
 * Some valid graphs can't be placed on the WebGPU provider: RT-DETR-style
 * detectors fail in ORT's partitioner ("Provider type for Cast node … is not
 * set"). Unlike chat, a one-shot playground model is fine on the CPU, so it is
 * retried there rather than called broken. The retry needs a fresh worker:
 * transformers.js 4.2.0 chains every session it creates on one promise
 * (backends/onnx.js), so after one failure all later ones in that worker fail.
 */
function refusedByGpu(spec: LoadSpec, { code, phase }: { code: FailureCode; phase: "load" | "run" }): boolean {
  return phase === "load" && code === "bad-export" && spec.device === "webgpu" && taskSpec(spec.task).surface === "playground";
}

/** Distributes over the union, so each variant keeps its own fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type WorkerCall = DistributiveOmit<ModelJob, "id" | "earlier"> | Omit<ReleaseJob, "id">;

/** What every job takes: an owner whose abort interrupts it and rejects with the signal's reason, and optional status. */
export interface Run {
  signal: AbortSignal;
  /** Download/compile status: transient, never content. */
  onProgress?(text: string): void;
  /** Called once, when the job succeeded. */
  onStats?(stats: RunStats): void;
  /** Real use when absent. */
  origin?: RunRecord["origin"];
  /** What subscribeJobs() listeners hear about this job, for the one that ran it. */
  onEnd?(report: JobReport): void;
}

/**
 * One round trip: mint an id, filter the shared channel down to this job's
 * replies, settle on the terminal message or on abort, whichever comes first.
 * `text` collects streamed tokens and `data` a result; each verb below reads the
 * one its job answers with.
 */
function request(
  message: WorkerCall,
  { signal, onProgress, onStats, onToken, origin = { kind: "use" }, onEnd }: Run & { onToken?(delta: string): void }
): Promise<{ text: string; data: unknown }> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (origin.kind === "use") for (const listener of useListeners) listener();
  const id = crypto.randomUUID();
  // Reassigned if the worker restarts while this request waits in its queue.
  let worker = getWorker();
  let sent = message;
  let earlier: FailedLoad | undefined;

  return new Promise((resolve, reject) => {
    let text = "";
    let stats: RunStats | null = null;
    const finished = (): JobReport["outcome"] => (signal.aborted ? { result: "stopped" } : { result: "worked", stats });
    const report = (outcome: JobReport["outcome"]) => {
      if (sent.type === "release") return;
      const ended = { spec: sent.spec, isPublic: publicModels.has(sent.spec.modelId), origin, outcome };
      onEnd?.(ended);
      for (const listener of jobListeners) listener(ended);
    };

    const onMessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (msg.id !== id) return;
      if (msg.type === "served") {
        if (sent.type !== "release") publicModels.add(sent.spec.modelId);
        return;
      }
      const ended = msg.type === "done" || msg.type === "result" || msg.type === "error";
      if (signal.aborted && !ended) return;

      switch (msg.type) {
        case "progress":
          onProgress?.(msg.text);
          break;
        case "token":
          text += msg.delta;
          onToken?.(msg.delta);
          break;
        case "stats":
          stats = msg.stats;
          onStats?.(stats);
          break;
        case "done":
          cleanup();
          report(finished());
          resolve({ text, data: undefined });
          break;
        case "result":
          cleanup();
          report(finished());
          resolve({ text, data: msg.data });
          break;
        case "error":
          if (sent.type !== "release" && refusedByGpu(sent.spec, msg)) {
            refusedByWebGPU.add(loadKey(sent.spec));
            earlier = msg.failedLoad;
            // A stopped job has left the queue, and its model may still run on the CPU.
            if (signal.aborted) {
              cleanup();
              report(finished());
            }
            restartWorker();
            break;
          }
          cleanup();
          report({ result: "failed", phase: msg.phase, code: msg.code });
          reject(new ForgeError(msg.code, msg.detail));
          if (!msg.reusable) restartWorker();
          break;
      }
    };

    // The worker answers an interrupt only once its current step ends, and a cold
    // load is one step that takes minutes, so the caller settles here. The message
    // listener stays: if the stopped job goes on to break the worker, the jobs
    // queued behind it still need a fresh one.
    const onAbort = () => {
      worker.postMessage({ type: "interrupt", id } satisfies WorkerRequest);
      pending.delete(id);
      reject(signal.reason);
    };

    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
      pending.delete(id);
    };

    const send = () => {
      worker = getWorker();
      text = "";
      stats = null;
      worker.addEventListener("message", onMessage);
      signal.addEventListener("abort", onAbort);
      sent = message.type === "release" ? message : { ...message, spec: placed(message.spec) };
      worker.postMessage({ ...sent, id, earlier } as WorkerRequest);
    };

    const resend = () => {
      cleanup();
      pending.set(id, resend);
      send();
    };
    pending.set(id, resend);
    send();
  });
}

export interface Generation extends Run {
  onToken(delta: string): void;
  /**
   * Decode greedily to exactly this many new tokens, past any end of reply, so
   * two runs do the same work. Absent, the reply is sampled and ends itself.
   */
  exactNewTokens?: number;
}

/** Streams a chat reply token by token. */
export async function generate(spec: LoadSpec, messages: ChatTurn[], o: Generation): Promise<void> {
  await request({ type: "generate", spec, messages, exactNewTokens: o.exactNewTokens }, o);
}

export async function transcribe(spec: LoadSpec, audio: Float32Array, o: Run): Promise<string> {
  return (await request({ type: "transcribe", spec, audio }, o)).text;
}

/** Runs a playground task; resolves with the output its task's Shape promises. */
export async function run(spec: LoadSpec, input: RunInput, o: Run): Promise<unknown> {
  return (await request({ type: "run", spec, input }, o)).data;
}

/** Downloads and compiles a model, so its first job starts at once. */
export async function preload(spec: LoadSpec, o: Run): Promise<void> {
  await request({ type: "preload", spec }, o);
}

/** One tool-calling turn; resolves with the model's raw turn, special tokens kept. */
export async function route(spec: LoadSpec, messages: RouteTurn[], tools: unknown[], o: Run): Promise<string> {
  return String((await request({ type: "route", spec, messages, tools }, o)).data ?? "");
}

/**
 * Drop a model from the worker's memory. The disk cache and the GPU copy are
 * separate, so removing the bytes alone left the VRAM occupied for the life of
 * the tab.
 */
export async function release(modelId: string): Promise<void> {
  // No worker means nothing is loaded — don't spawn one just to free nothing.
  if (!worker) return;
  await request({ type: "release", modelId }, { signal: DETACHED });
}

/**
 * Tear the worker down entirely, freeing the GPU. For leaving the page — NOT for
 * unmounting a chat: the warm model surviving navigation is the whole point of
 * the singleton, and re-compiling costs tens of seconds.
 */
function terminateWorker(): void {
  worker?.terminate();
  worker = null;
}

// Leaving the page should hand the GPU back rather than waiting for the tab to
// be reclaimed. pagehide (not beforeunload) also covers the bfcache path.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => terminateWorker());
}
