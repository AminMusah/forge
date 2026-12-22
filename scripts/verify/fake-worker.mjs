/** Stands in for worker.ts: records what it was sent, and answers when the test says so. */
export class FakeWorker extends EventTarget {
  static all = [];
  sent = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  postMessage(message) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  answer(message) {
    if (!this.terminated) this.dispatchEvent(new MessageEvent("message", { data: message }));
  }
  jobs(type = "generate") {
    return this.sent.filter((m) => m.type === type);
  }
}
