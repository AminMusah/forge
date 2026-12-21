self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;

  if (request.type === "configure") {
    device = request.device;
    return;
  }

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
    try {
      switch (request.type) {
        case "preload":
          await load(request.spec, request.id);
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
      // The copy the user sees is chosen from the code, and the patterns are
      // broad, so keep the raw trace findable.
      console.error("[browser-model]", error);
      const { code, detail } = classify(error, "ort");
      post({ type: "error", id: request.id, code, phase, detail });
    }
  });
});
