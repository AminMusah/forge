import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { captioningRepoFiles, stubHubRepo } from "../trap.mjs";
import { endedJob, recordWorker, workerTraffic } from "../worker-traffic.mjs";

export const id = "chat.silence-is-not-a-failed-model";
export const feature = "chat";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = ["445c7dbe81c1e55ffae3ceec4792f527ddc56910"];
export const files = [
  "lib/browser-models/**",
  "lib/dictation.ts",
  "lib/forge-error.ts",
  "hooks/use-dictation.ts",
  "components/chat/chat-input.tsx",
  "scripts/verify/trap.mjs",
  "scripts/verify/worker-traffic.mjs",
  "package.json",
];
export const asserts =
  "Dictating with nobody speaking tells the user no speech was heard and what to try, and the job ends as no-speech rather than as a failure of the model";
export const timeoutMs = 5 * 60_000;

const WAIT = { timeout: 120_000 };

/** A GPU the microphone button can find, though every model runs on the CPU, and a microphone that hums. */
function machine() {
  Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => ({ info: {} }) } });
  navigator.mediaDevices.getUserMedia = async () => {
    const audio = new AudioContext();
    const hum = audio.createOscillator();
    const out = audio.createMediaStreamDestination();
    hum.connect(out);
    hum.start();
    await audio.resume();
    return out.stream;
  };
}

export async function run({ page, context, evidence, stub }) {
  const { DICTATION_MODEL } = await importApp("lib/dictation.ts");
  const { defaultModels } = await importApp("lib/models.ts");
  await stubHubRepo(stub, DICTATION_MODEL.id, captioningRepoFiles("[BLANK_AUDIO]"));
  await recordWorker(context);
  await context.addInitScript(machine);
  const model = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  await page.goto("/");
  await page.evaluate((chat) => localStorage.setItem("forge-chats", JSON.stringify({ state: { chats: [chat] }, version: 1 })), {
    id: "verify-dictation",
    title: "Verify dictation",
    updatedAt: "2026-01-01",
    modelId: model.id,
    messages: [],
  });
  // next dev compiles the worker when the first job needs it, and the Fast Refresh that follows drops a recording.
  await page.goto("/c/verify-dictation?forge-device=wasm");
  await page.getByRole("button", { name: "Voice input" }).click();
  await endedJob(page, 0, WAIT);
  await page.reload();

  await page.getByRole("button", { name: "Voice input" }).click();
  await page.getByRole("button", { name: "Stop recording" }).waitFor();
  await page.waitForTimeout(1_500);
  await page.getByRole("button", { name: "Stop recording" }).click();
  await page.waitForFunction(() => window.__verifyWorker.jobs().some((job) => job.type === "transcribe" && job.endedAt), null, WAIT);
  const { answers } = (await workerTraffic(page)).find(({ request }) => request.type === "transcribe");
  const ending = answers.at(-1);
  const toast = await page.locator("[data-sonner-toast]").first().innerText();
  await evidence.screenshot("nobody-spoke");
  evidence.note("the job ended", ending);
  evidence.note("the user read", toast);
  assert.equal(ending.code, "no-speech", "silence is told apart from a model that failed");
  assert.match(toast, /No speech was heard.*microphone/, "the user isn't told what to try");
}
