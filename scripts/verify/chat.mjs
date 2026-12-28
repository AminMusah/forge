import { importApp } from "./harness.mjs";

/**
 * Records the chat jobs sent to the worker and the token messages it answers with (what the
 * model really produced, whatever the UI does with it) and keeps the microphone stream, so a check can end its track.
 */
function instrument() {
  if (window.top !== window) return;
  window.__verifyTokens = [];
  window.__verifyJobs = [];
  window.__verifyEnded = [];
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (event) => {
        if (event.data?.type === "token") window.__verifyTokens.push({ at: performance.now(), id: event.data.id });
        if (/^(done|error)$/.test(event.data?.type)) window.__verifyEnded.push(event.data.id);
      });
    }
    postMessage(message, ...rest) {
      if (message?.type === "generate") window.__verifyJobs.push(message.id);
      super.postMessage(message, ...rest);
    }
  };
  const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    window.__verifyMic = await getUserMedia(constraints);
    return window.__verifyMic;
  };
}

/** Opens an empty chat with the curated on-device chat model, with the worker and microphone instrumented. */
export async function openBrowserChat(page) {
  const { defaultModels } = await importApp("lib/models.ts");
  const model = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  const chat = { id: "verify-chat", title: "Verify chat", updatedAt: "2026-01-01", modelId: model.id, messages: [] };
  await page.addInitScript(instrument);
  // A page of this origin without the app, whose stores would write over what is put here.
  await page.goto("/icon.svg");
  await page.evaluate(
    ({ models, chat }) => {
      localStorage.setItem("forge-models", JSON.stringify({ state: { models, selectedModel: models.find((m) => m.id === chat.modelId) }, version: 1 }));
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats: [chat] }, version: 1 }));
    },
    { models: defaultModels, chat }
  );
  await page.goto(`/c/${chat.id}`);
  return model;
}

export const now = (page) => page.evaluate(() => performance.now());

/** Whether the worker has finished with the `job`-th message sent (from 0). */
export const jobEnded = (page, job) => page.evaluate((job) => window.__verifyEnded.includes(window.__verifyJobs[job]), job);

/** Tokens the worker produced, after `since` and for the `job`-th message sent (from 0) when given. */
export const tokenCount = (page, { since = 0, job } = {}) =>
  page.evaluate(
    ({ since, job }) => window.__verifyTokens.filter((t) => t.at > since && (job === undefined || t.id === window.__verifyJobs[job])).length,
    { since, job }
  );

/** The conversation as the user reads it, without the composer's draft. */
export function transcript(page) {
  return page.evaluate(() => {
    const draft = document.querySelector("textarea")?.value;
    return draft ? document.body.innerText.replace(draft, "") : document.body.innerText;
  });
}

export async function send(page, text) {
  await page.locator("textarea").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Stop generating" }).waitFor({ timeout: 10_000 });
}

/** Presses Stop; `settledMs` is how long until the composer offered Send again, or null if it didn't within `timeout`. */
export async function stop(page, timeout) {
  await page.getByRole("button", { name: "Stop generating" }).click();
  const stoppedAt = await now(page);
  const settled = await page
    .getByRole("button", { name: "Send message" })
    .waitFor({ timeout })
    .then(() => true, () => false);
  return { stoppedAt, settledMs: settled ? Math.round((await now(page)) - stoppedAt) : null };
}

/** Records the fixture for a few seconds, optionally ends the microphone's track first, then presses Stop recording. */
export async function dictate(page, { micGone }) {
  await page.getByRole("button", { name: "Voice input" }).click();
  await page.getByRole("button", { name: "Stop recording" }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(3_500);
  if (micGone) {
    await page.evaluate(() => window.__verifyMic.getTracks().forEach((track) => track.stop()));
    await page.waitForTimeout(500);
  }
  await page.getByRole("button", { name: "Stop recording" }).click();
  // While transcribing, the button is labelled "Voice input" again but aria-disabled.
  const settled = await page
    .getByRole("button", { name: "Voice input", disabled: false })
    .waitFor({ timeout: 90_000 })
    .then(() => true, () => false);
  return { settled, text: await page.locator("textarea").inputValue() };
}
