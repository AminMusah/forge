import { APICallError } from "ai";

import { LOCAL_ENDPOINT_WHEN_HOSTED, localProvidersAvailable } from "@/lib/connection";

/**
 * Forge's one failure vocabulary. A failure gets its code where it is thrown
 * (or in classify(), when a library only reports text), and every reader
 * branches on the code: the copy the user sees, whether the worker restarts,
 * whether the model is quarantined, which HTTP status a route answers.
 * Matching on message text anywhere else breaks the moment a library rewords one.
 */
export type FailureCode =
  | "no-webgpu"
  | "gpu-limits"
  | "no-architecture"
  | "bad-export"
  | "out-of-memory"
  | "runtime-trap"
  /** A run's output broke its task's Shape in lib/tasks.ts. */
  | "output-contract"
  /** The Hub, or the CDN with ONNX Runtime, stopped answering while a model loaded. */
  | "download-failed"
  /** The user's image isn't one this browser can decode. */
  | "unreadable-image"
  /** Transcription ran and heard nobody speak. */
  | "no-speech"
  /** A response without Forge's marker: a CDN, firewall or proxy answered, not a Forge route. */
  | "edge-rejected"
  /** The request never got an answer: offline, DNS, a dropped connection. */
  | "network"
  | "invalid-request"
  | "needs-token"
  | "needs-provider"
  /** Retrying can't help until the user brings a credential: the free playgrounds or their HF credits are spent. */
  | "allowance-spent"
  | "rate-limited"
  | "no-code"
  | "upstream-failed"
  | "token-rejected"
  | "hf-unreachable"
  /** The server won't fetch this base URL at all (scheme, or a private address on a hosted Forge). */
  | "endpoint-refused"
  /** The endpoint was fetched but didn't verify: unreachable, key rejected, or an HTTP error. */
  | "endpoint-unverified"
  | "local-when-hosted"
  | "local-unreachable"
  | "model-not-installed"
  /** A run record that no browser could have measured, or whose model isn't public. */
  | "run-refused"
  | "unknown";

interface Failure {
  /** What the user reads. Absent: the failure's own detail, so a new failure is never masked. */
  copy?: string;
  /** The model can't run in this browser, so it leaves the home page and the picker until the user removes it or it runs again. */
  quarantines: boolean;
}

const FAILURES: Record<FailureCode, Failure> = {
  // Don't name browsers to switch to. Every major one ships WebGPU now, so a
  // miss means an out-of-date browser, and on iOS every browser is WebKit.
  "no-webgpu": {
    copy: "This model needs WebGPU, which this browser doesn't support. Update your browser — on iPhone or iPad that means iOS 26 or later.",
    quarantines: false,
  },
  "gpu-limits": {
    copy: "This model is too complex for your GPU's WebGPU limits. Try a smaller model for this task.",
    quarantines: true,
  },
  "no-architecture": {
    copy: "This model's config doesn't say what architecture it is, so it can't run in the browser. Try a different model for this task.",
    quarantines: true,
  },
  "bad-export": {
    copy: "This model couldn't be loaded — its ONNX file looks broken (a bad export). Try a different model for this task.",
    quarantines: true,
  },
  // Memory pressure comes and goes with whatever else the GPU holds.
  "out-of-memory": {
    copy: "Ran out of GPU memory for this model. Try a smaller model, or free up memory and reload.",
    quarantines: false,
  },
  "runtime-trap": { quarantines: true },
  // The task's adapter, not the model, is what broke the contract.
  "output-contract": { quarantines: false },
  "download-failed": {
    copy: "The model's download was interrupted. Check your connection and try again.",
    quarantines: false,
  },
  "unreadable-image": { copy: "That image couldn't be read. Try a JPEG, PNG or WebP.", quarantines: false },
  "no-speech": {
    copy: "No speech was heard in that audio. Check your microphone, or try a clearer recording.",
    quarantines: false,
  },
  "edge-rejected": {
    copy: "The request was refused before it reached Forge. Try again in a moment.",
    quarantines: false,
  },
  network: { copy: "Couldn't reach Forge. Check your connection and try again.", quarantines: false },
  "invalid-request": { copy: "Forge couldn't read that request.", quarantines: false },
  "needs-token": { copy: "Add your Hugging Face token to start chatting.", quarantines: false },
  "needs-provider": { copy: "Add a chat provider to chat with your own model.", quarantines: false },
  "allowance-spent": { quarantines: false },
  "rate-limited": { quarantines: false },
  "no-code": { copy: "The model returned no code.", quarantines: false },
  "upstream-failed": { quarantines: false },
  "token-rejected": { copy: "That token was rejected by Hugging Face.", quarantines: false },
  "hf-unreachable": { copy: "Could not reach Hugging Face. Check your connection.", quarantines: false },
  "endpoint-refused": { quarantines: false },
  "endpoint-unverified": { quarantines: false },
  "local-when-hosted": { copy: LOCAL_ENDPOINT_WHEN_HOSTED, quarantines: false },
  "local-unreachable": { copy: "Couldn't reach the local server. Is Ollama running?", quarantines: false },
  "model-not-installed": {
    copy: "That model isn't installed on your local server. Pull it (for Ollama, `ollama pull <model id>`) or pick another from the list.",
    quarantines: false,
  },
  "run-refused": { quarantines: false },
  unknown: { quarantines: false },
};

export const FAILURE_CODES = Object.keys(FAILURES) as [FailureCode, ...FailureCode[]];

export function failureMessage(code: FailureCode, detail: string): string {
  return FAILURES[code].copy ?? detail;
}

export function quarantines(code: FailureCode): boolean {
  return FAILURES[code].quarantines;
}

export type WireFailure = { forge: 1; code: FailureCode; detail: string };

/** A failure with its code. `message` is the copy for the user; `detail` keeps the raw text for logs. */
export class ForgeError extends Error {
  readonly code: FailureCode;
  readonly detail: string;
  constructor(code: FailureCode, detail = "") {
    super(failureMessage(code, detail));
    this.name = "ForgeError";
    this.code = code;
    this.detail = detail;
  }

  /** Forge's own failures carry `forge: 1`, which no edge ever sends. */
  toWire(): WireFailure {
    return { forge: 1, code: this.code, detail: this.detail };
  }

  /**
   * Reads a failure that crossed a boundary. Without the marker the body isn't
   * ours (a CDN's `{error: {message}}` or an HTML page), whatever its shape, so
   * it is an edge rejection described by its status.
   */
  static fromWire(body: unknown, status: number): ForgeError {
    if (isWire(body)) return new ForgeError(body.code, body.detail);
    return new ForgeError("edge-rejected", `HTTP ${status}`);
  }
}

function isWire(body: unknown): body is WireFailure {
  if (typeof body !== "object" || body === null) return false;
  const { forge, code, detail } = body as Record<string, unknown>;
  return forge === 1 && typeof code === "string" && code in FAILURES && typeof detail === "string";
}

/**
 * Libraries that only report failures as text, and what their text means.
 * These are facts about a model, a device or the user's own server, not Forge
 * bugs. Anything unmatched stays "unknown" and its text reaches the user.
 */
const PATTERNS = {
  ort: [
    // A valid model whose shader exceeds this GPU's per-stage storage-buffer cap.
    ["gpu-limits", /storage\s*buffers|maxStorageBuffersPerShaderStage/i],
    // The repo's config.json names no architecture, so transformers.js can't build it.
    ["no-architecture", /Unsupported model type: (null|undefined)/i],
    // A malformed ONNX export, or a graph WebGPU's provider can't place.
    ["bad-export", /can't create a session|invalid model|InitializeStateFromModelFileGraphProto|Subgraph output/i],
    ["out-of-memory", /out of memory|OOM|failed to allocate/i],
    // What fetch and a body cut off half way say in each engine, then transformers.js on a busy or broken Hub.
    [
      "download-failed",
      /failed to fetch|network ?error|load failed|error in input stream|(timeout|server error|gateway|unavailable) error occurred while trying to load|Error \((429|5\d\d)\) occurred while trying to load/i,
    ],
  ],
  // A provider call from a route. Its status and body carry the meaning, not its text.
  "ai-sdk": [],
  // An OpenAI-compatible server on the user's machine (Ollama), called from the browser.
  "local-endpoint": [
    ["model-not-installed", /model ['"]?[^'"]+?['"]? not found|404/i],
    ["local-unreachable", /failed to fetch|networkerror|load failed|econnrefused|fetch failed/i],
  ],
} satisfies Record<string, [FailureCode, RegExp][]>;

export type ErrorOrigin = keyof typeof PATTERNS;

/** The one place error text is matched. `origin` picks whose wording to read. */
export function classify(error: unknown, origin: ErrorOrigin): ForgeError {
  if (error instanceof ForgeError) return error;
  if (origin === "ai-sdk") return providerFailure(error);
  const detail = error instanceof Error ? error.message : String(error);
  // A WASM trap leaves ONNX Runtime's module corrupt, so every later load in
  // the same worker would fail the same way.
  if (origin === "ort" && error instanceof WebAssembly.RuntimeError) return new ForgeError("runtime-trap", detail);
  const code = PATTERNS[origin].find(([, pattern]) => pattern.test(detail))?.[0] ?? "unknown";
  // A hosted page can't reach loopback at all, so "is Ollama running?" would
  // send the user off to fix something that isn't broken (6e14514).
  if (code === "local-unreachable" && !localProvidersAvailable()) return new ForgeError("local-when-hosted", detail);
  return new ForgeError(code, detail);
}

/**
 * The AI SDK masks an HTTP failure behind generic text ("The request was
 * rejected as invalid"), so the detail is what the provider's body said.
 * lib/hf-router.ts digs the router's real status out of the HTTP 200 it hides
 * failures in, so a 402 here is a real "no credits left".
 */
function providerFailure(error: unknown): ForgeError {
  let detail = error instanceof Error ? error.message : String(error);
  if (!APICallError.isInstance(error)) return new ForgeError("upstream-failed", detail);
  try {
    const body = JSON.parse(error.responseBody ?? "");
    const said = body?.error?.message ?? body?.error ?? body?.message;
    if (typeof said === "string" && said) detail = said;
  } catch {
    // Not JSON (an HTML error page): the SDK's own message is all there is.
  }
  if (error.statusCode === 402) return new ForgeError("allowance-spent", detail);
  if (error.statusCode === 429) return new ForgeError("rate-limited", detail);
  return new ForgeError("upstream-failed", detail);
}
