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
    try {
      switch (request.type) {
        case "preload":
          await load(request.modelId, request.dtype, request.task, request.id);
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
      post({
        type: "error",
        id: request.id,
        message: friendlyError(error),
      });
    }
  });
});

/**
 * Turns ONNX Runtime / WebGPU backend failures into a plain next step. These
 * aren't Forge bugs — they're facts about a given model on a given GPU — but the
 * raw C++ traces are unreadable. Known cases become "try a different model";
 * anything unrecognised passes through so we never mask a genuinely new failure.
 */
function friendlyError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  // A valid model whose shader exceeds this GPU's per-stage storage-buffer cap.
  if (/storage\s*buffers|maxStorageBuffersPerShaderStage/i.test(message)) {
    return "This model is too complex for your GPU's WebGPU limits. Try a smaller model for this task.";
  }

  // A malformed ONNX export the runtime refuses to load — fails for any device.
  if (
    /can't create a session|invalid model|InitializeStateFromModelFileGraphProto|Subgraph output/i.test(
      message
    )
  ) {
    return "This model couldn't be loaded — its ONNX file looks broken (a bad export). Try a different model for this task.";
  }

  // Out of GPU memory during load/compile.
  if (/out of memory|OOM|failed to allocate/i.test(message)) {
    return "Ran out of GPU memory for this model. Try a smaller model, or free up memory and reload.";
  }

  return message;
}
