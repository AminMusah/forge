/**
 * Runs in the page before the app and answers the jobs it sends its model worker, one at a time as
 * the worker does. `plays` says how: "works", "fails", or "hangs" once the model has loaded.
 */
function answerJobs({ words, failure }) {
  if (window.top !== window) return;
  const model = { plays: "works", jobs: 0, held: null, release: () => {} };
  window.__verifyModel = {
    play: (plays) => (model.plays = plays),
    hold: () => (model.held = new Promise((resolve) => (model.release = resolve))),
    release: () => {
      model.release();
      model.held = null;
    },
    jobs: () => model.jobs,
  };

  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    warm = null;
    queue = Promise.resolve();
    interrupts = new Map();

    postMessage(message, ...rest) {
      if (message?.type === "interrupt") return this.interrupts.get(message.id)?.();
      if (!message?.spec) return super.postMessage(message, ...rest);
      model.jobs++;
      const stopped = new Promise((resolve) => this.interrupts.set(message.id, () => resolve("stopped")));
      this.queue = this.queue.then(() => this.answer(message, stopped));
    }

    async answer({ id, type, spec }, stopped) {
      const say = (answer) => this.dispatchEvent(new MessageEvent("message", { data: { id, ...answer } }));
      const firstRun = this.warm !== spec.modelId;
      const load = firstRun ? { source: "cache", ms: 900, phases: { filesMs: 300, sessionMs: 600 } } : { source: "memory" };
      const stats = (work) => say({ type: "stats", stats: { load, device: spec.device, dtype: spec.dtype, ...work } });
      say({ type: "served" });
      this.warm = spec.modelId;
      if (type === "preload") {
        stats({ kind: "load" });
        return say({ type: "done" });
      }
      if (model.plays === "fails") return say({ type: "error", code: "unknown", phase: "run", detail: failure, reusable: false });
      if (model.plays === "hangs") return void (await stopped, say({ type: "done" }));
      for (const [i, word] of words.entries()) {
        say({ type: "token", delta: `${word} ` });
        if (i === 0 && model.held && (await Promise.race([model.held, stopped])) === "stopped") return say({ type: "done" });
      }
      stats({ kind: "generation", firstRun, promptTokens: 480, newTokens: words.length, ttftMs: 4000, prefillTokensPerSecond: 130, decodeTokensPerSecond: 12.5 });
      say({ type: "done" });
    }
  };
}

/** What ONNX Runtime says when a graph fails: long, and with stretches no line can break in. */
const FAILURE = `failed to call OrtRun(). ERROR_CODE: 1, ERROR_MESSAGE: Non-zero status code returned while running MultiHeadAttention node. Name:'/model/layers.0/attn/MultiHeadAttention/output_0/Reshape_token_${"0123456789".repeat(8)}' Status Message: /onnxruntime_src/onnxruntime/core/providers/webgpu/webgpu_context.cc:263 Failed to dispatch program.`;

/** Every on-device chat model answers with `words`, on any machine and with no download. Steer it with steerModel(). */
export const standInModel = (context, { words = ["one", "two", "three"] } = {}) => context.addInitScript(answerJobs, { words, failure: FAILURE });

/** `verb`: play("works" | "fails" | "hangs"), hold() a reply after its first word, or release() it. */
export const steerModel = (page, verb, arg) => page.evaluate(([verb, arg]) => void window.__verifyModel[verb](arg), [verb, arg]);
export const jobsSent = (page) => page.evaluate(() => window.__verifyModel.jobs());
