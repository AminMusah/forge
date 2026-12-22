/** Runs in the page before the app: records every job the app sends its model worker and what came back, on the page's own clock. */
function record() {
  if (window.top !== window) return;
  const jobs = new Map();
  const traffic = new Map();
  let live;
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      live = this;
      this.addEventListener("message", ({ data }) => {
        const job = jobs.get(data?.id);
        if (!job) return;
        traffic.get(data.id).answers.push(data);
        const at = performance.now();
        if (data.type === "token") {
          job.firstTextAt ??= at;
          job.text += data.delta;
          job.texts++;
        }
        if (data.type === "stats") job.stats = data.stats;
        if (data.type === "error") job.error = data.detail;
        if (/^(done|result|error)$/.test(data.type)) job.endedAt = at;
      });
    }
    postMessage(message, ...rest) {
      if (message?.spec && !traffic.has(message.id)) traffic.set(message.id, { request: message, answers: [] });
      if (message?.spec) jobs.set(message.id, { type: message.type, spec: message.spec, sentAt: jobs.get(message.id)?.sentAt ?? performance.now(), text: "", texts: 0 });
      super.postMessage(message, ...rest);
    }
  };
  window.__verifyWorker = { jobs: () => [...jobs.values()], traffic: () => [...traffic.values()], post: (message) => live.postMessage(message), job: (id) => jobs.get(id) };
}

export const recordWorker = (context) => context.addInitScript(record);

/** The `index`-th job the page sent since it loaded (from 0; -1 is the last), once it ended. Times are the page's performance.now(). */
export async function endedJob(page, index, { timeout }) {
  await page.waitForFunction((index) => window.__verifyWorker.jobs().at(index)?.endedAt, index, { timeout });
  return page.evaluate((index) => window.__verifyWorker.jobs().at(index), index);
}

/** Everything the page sent the worker for each job, prompt included, and every message that came back. */
export const workerTraffic = (page) => page.evaluate(() => window.__verifyWorker.traffic());

/** Sends the app's own live worker one more job and returns it once it ended. The app must have started the worker. */
export async function askWorker(page, message, { timeout }) {
  const id = await page.evaluate((message) => {
    const id = crypto.randomUUID();
    window.__verifyWorker.post({ ...message, id });
    return id;
  }, message);
  await page.waitForFunction((id) => window.__verifyWorker.job(id).endedAt, id, { timeout });
  return page.evaluate((id) => window.__verifyWorker.job(id), id);
}
