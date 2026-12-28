import { decodeToMono16k } from "@/lib/audio";
import { useModelPerfStore } from "@/hooks/use-model-perf-store";
import { run, type LoadSpec, type RunInput } from "@/lib/browser-models";
import { ForgeError, type FailureCode } from "@/lib/forge-error";
import { DETACHED } from "@/lib/lifetime";
import { playgroundContract, type HfTask } from "@/lib/tasks";

/**
 * The bridge between a generated playground (running in a sandboxed iframe) and
 * the model (running in Forge's one warm worker).
 *
 * The whole reason this exists: the generated UI must reach the model WITHOUT
 * re-downloading it or spinning a second WebGPU context. So the iframe never
 * touches the model — it `postMessage`s `forge.run(input)` to the parent, the
 * parent proxies to the warm worker, and the result comes back. A happy
 * consequence: the iframe does no GPU work, so it needs no cross-origin
 * isolation (COOP/COEP) — those only matter for WebGPU/SharedArrayBuffer, which
 * live in the parent's worker, not here.
 */

/** Parent-side: run the model in the warm worker, resolve with the output its task's Shape promises. */
export async function runModel(
  spec: LoadSpec,
  input: RunInput,
  onProgress?: (text: string) => void
): Promise<unknown> {
  // Audio can't be decoded in the worker (no AudioContext), so do it here and
  // pass samples.
  if (input.audio) {
    onProgress?.("Reading audio…");
    input = {
      ...input,
      audioSamples: await decodeToMono16k(input.audio),
      audio: undefined,
    };
  }

  return run(spec, input, {
    // A playground has no way to cancel a run yet.
    signal: DETACHED,
    onProgress,
    // The playground's own UI decides when the model runs, so these land per
    // action rather than per stream — "last run", not a live rate.
    onStats: (stats) => useModelPerfStore.getState().setStats(spec.modelId, stats),
  });
}

/**
 * What a playground may ask of the model. The pipelines fetch any address they
 * are given as a picture or a recording, wherever in the input it is, and a
 * playground must not reach the network through them. So a picture or recording
 * has to be the data itself, and a task that takes one gets no text in its place.
 */
export function acceptedInput(task: HfTask, { image, audio, text, labels, context, options }: RunInput): RunInput {
  const kind = playgroundContract(task).input;
  const isData = (url: unknown) => typeof url === "string" && /^data:/i.test(url);
  if (kind === "image") {
    if (!isData(image)) throw new ForgeError("unreadable-image", "forge.run() takes a picture as a data URL");
    return { image, text, labels, context, options };
  }
  if (kind === "audio") {
    if (!isData(audio)) throw new ForgeError("unreadable-file", "forge.run() takes a recording as a data URL");
    return { audio, labels, options };
  }
  return { text, labels, context, options };
}

/** Message envelope on the iframe↔parent channel. `__forge` namespaces it. */
interface ForgeMessage {
  __forge: true;
  kind: "run" | "result" | "error" | "progress";
  callId: string;
  input?: RunInput;
  data?: unknown;
  message?: string;
  /** Lets generated code (and verify) tell a broken output contract from a failed run. */
  code?: FailureCode;
  text?: string;
}

function isForgeMessage(value: unknown): value is ForgeMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { __forge?: unknown }).__forge === true
  );
}

/**
 * Parent-side: proxy `forge.run()` calls from ONE playground iframe to the warm
 * worker. Returns a teardown to detach when the playground unmounts.
 *
 * The iframe is sandboxed to an opaque origin, so it's identified by its window
 * (`event.source`), not its origin (which is "null"), and replies go back with a
 * "*" target — the only option for an opaque-origin frame.
 */
export function installPlaygroundBridge(
  iframe: HTMLIFrameElement,
  spec: LoadSpec
): () => void {
  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    if (!isForgeMessage(event.data) || event.data.kind !== "run") return;

    const { callId, input } = event.data;
    const reply = (payload: Partial<ForgeMessage>) =>
      iframe.contentWindow?.postMessage(
        { __forge: true, callId, ...payload },
        "*"
      );

    Promise.resolve()
      .then(() => runModel(spec, acceptedInput(spec.task, input ?? {}), (text) => reply({ kind: "progress", text })))
      .then((data) => reply({ kind: "result", data }))
      .catch((error: unknown) =>
        reply({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          code: error instanceof ForgeError ? error.code : undefined,
        })
      );
  };

  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/**
 * The iframe-side SDK, injected into the generated page as a `<script>`. It's the
 * `forge` object the generated code calls. Kept as a source string because it
 * runs in the iframe's context, not ours — the agent writes UI against
 * `forge.run(input)` and never sees this plumbing.
 */
export const FORGE_SDK_SOURCE = /* js */ `
(() => {
  const pending = new Map();
  // A sandboxed opaque-origin iframe doesn't always expose crypto.randomUUID.
  const uid = () =>
    (self.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2);
  window.addEventListener("message", (event) => {
    const m = event.data;
    if (!m || m.__forge !== true || !pending.has(m.callId)) return;
    const { resolve, reject, onProgress } = pending.get(m.callId);
    if (m.kind === "progress") { onProgress && onProgress(m.text); return; }
    pending.delete(m.callId);
    if (m.kind === "result") resolve(m.data);
    else if (m.kind === "error") reject(Object.assign(new Error(m.message), { code: m.code }));
  });

  window.forge = {
    /** Run the pinned model on an input; resolves with the task's native output. */
    run(input, onProgress) {
      const callId = uid();
      return new Promise((resolve, reject) => {
        pending.set(callId, { resolve, reject, onProgress });
        parent.postMessage({ __forge: true, kind: "run", callId, input }, "*");
      });
    },
  };
})();
`;
