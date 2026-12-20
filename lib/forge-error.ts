/**
 * Forge's one failure vocabulary. A failure gets its code where it is thrown
 * (or in classify(), when a library only reports text), and every reader
 * branches on the code: the copy the user sees, whether the worker restarts,
 * whether the model is quarantined. Matching on message text anywhere else
 * breaks the moment a library rewords one.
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
  /** A response without Forge's marker: a CDN, firewall or proxy answered, not a Forge route. */
  | "edge-rejected"
  | "unknown";

interface Failure {
  /** What the user reads. Absent: the failure's own text, so a new failure is never masked. */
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
  "edge-rejected": {
    copy: "The request was refused before it reached Forge. Try again in a moment.",
    quarantines: false,
  },
  unknown: { quarantines: false },
};

export function failureMessage(code: FailureCode, detail: string): string {
  return FAILURES[code].copy ?? detail;
}

export function quarantines(code: FailureCode): boolean {
  return FAILURES[code].quarantines;
}

/** A failure with its code. `message` is the copy for the user; `detail` keeps the raw text for logs. */
export class ForgeError extends Error {
  readonly code: FailureCode;
  readonly detail: string;
  constructor(code: FailureCode, detail: string) {
    super(failureMessage(code, detail));
    this.name = "ForgeError";
    this.code = code;
    this.detail = detail;
  }

  /** Forge's own failures carry `forge: 1`, which no edge ever sends. */
  toWire(): { forge: 1; code: FailureCode; detail: string } {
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

function isWire(body: unknown): body is { forge: 1; code: FailureCode; detail: string } {
  if (typeof body !== "object" || body === null) return false;
  const { forge, code, detail } = body as Record<string, unknown>;
  return forge === 1 && typeof code === "string" && code in FAILURES && typeof detail === "string";
}

/**
 * Libraries that only report failures as text, and what their text means.
 * These are facts about a model on a given device, not Forge bugs. Anything
 * unmatched stays "unknown" and its text reaches the user.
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
  ],
} satisfies Record<string, [FailureCode, RegExp][]>;

export type ErrorOrigin = keyof typeof PATTERNS;

/** The one place error text is matched. `origin` picks whose wording to read. */
export function classify(error: unknown, origin: ErrorOrigin): ForgeError {
  if (error instanceof ForgeError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  // A WASM trap leaves ONNX Runtime's module corrupt, so every later load in
  // the same worker would fail the same way.
  if (origin === "ort" && error instanceof WebAssembly.RuntimeError) return new ForgeError("runtime-trap", detail);
  const match = PATTERNS[origin].find(([, pattern]) => pattern.test(detail));
  return new ForgeError(match?.[0] ?? "unknown", detail);
}
