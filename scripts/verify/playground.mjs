import fs from "node:fs";
import path from "node:path";

import { importApp } from "./harness.mjs";

const FIXTURES_DIR = path.join(import.meta.dirname, "fixtures");

function dataURL(file, type) {
  return `data:${type};base64,${fs.readFileSync(path.join(FIXTURES_DIR, file)).toString("base64")}`;
}

const image = () => ({ image: dataURL("astronaut.jpg", "image/jpeg") });

/** The forge.run() input each task's fixture sends. A curated task without one fails the check until it gets one. */
export const FIXTURE_INPUTS = {
  "automatic-speech-recognition": () => ({ audio: dataURL("speech.wav", "audio/wav") }),
  "object-detection": image,
  "image-segmentation": image,
  "background-removal": image,
  "zero-shot-image-classification": () => ({ ...image(), labels: ["an astronaut", "a dog", "a city street"] }),
};

// Stands in for a generated UI: the check calls the same window.forge.run a generated playground does.
export const FIXTURE_PLAYGROUND = `document.body.textContent = "verify fixture playground";`;

export async function curatedPlaygroundModels() {
  const { defaultModels } = await importApp("lib/models.ts");
  const { taskSpec } = await importApp("lib/tasks.ts");
  return defaultModels
    .filter((model) => model.runtime === "browser" && taskSpec(model.task).surface === "playground")
    .map((model) => ({ model, shape: taskSpec(model.task).playground.shape }));
}

/** A playground chat whose only version is the fixture playground. The sidebar lists it as `Verify <name>`. */
export function playgroundChat(model, name = model.task, code = FIXTURE_PLAYGROUND) {
  return {
    id: `verify-${name}`,
    title: `Verify ${name}`,
    updatedAt: "2026-01-01",
    modelId: model.id,
    messages: [
      { id: `verify-${name}-request`, role: "user", content: `Verify ${name}` },
      { id: `verify-${name}-version`, role: "assistant", content: code },
    ],
  };
}

/**
 * Seeds the stores with one playground chat per model and the curated models (an
 * older commit may not curate them). Runs before any app script, so the stores hydrate from it.
 */
export async function seedPlaygrounds(context, models, code) {
  const { defaultModels } = await importApp("lib/models.ts");
  const chats = models.map((model) => playgroundChat(model, undefined, code));
  await context.addInitScript(
    ({ chats, models }) => {
      if (window.top !== window) return;
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
      localStorage.setItem("forge-models", JSON.stringify({ state: { models, selectedModel: models[0] }, version: 1 }));
    },
    { chats, models: defaultModels }
  );
  return (model) => `/c/verify-${model.task}`;
}

/** Playground chats holding only the user's request, so opening one generates its first version at `/c/verify-<name>`. */
export async function seedRequests(context, model, names) {
  const { defaultModels } = await importApp("lib/models.ts");
  const chats = names.map((name) => {
    const chat = playgroundChat(model, name);
    return { ...chat, messages: chat.messages.filter((m) => m.role === "user") };
  });
  await context.addInitScript(
    ({ chats, models }) => {
      if (window.top !== window) return;
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
      localStorage.setItem("forge-models", JSON.stringify({ state: { models, selectedModel: models[0] }, version: 1 }));
    },
    { chats, models: defaultModels }
  );
}

/** Opens a seeded playground and returns its iframe once window.forge is ready. */
export async function openPlayground(page, url) {
  await page.goto(url);
  return playgroundFrame(page);
}

/** The open playground's iframe once window.forge is ready. */
export async function playgroundFrame(page) {
  const handle = await page.waitForSelector('iframe[title="Generated playground"]', { timeout: 120_000 });
  const frame = await handle.contentFrame();
  await frame.waitForFunction(() => typeof window.forge?.run === "function", null, { timeout: 60_000 });
  return frame;
}

/** Calls forge.run(input) inside the playground iframe: iframe SDK, bridge, warm worker. */
export function runInPlayground(frame, input) {
  return frame.evaluate(
    (input) =>
      window.forge.run(input).then(
        (output) => ({ output }),
        (error) => ({ error: error?.message ?? String(error), code: error?.code })
      ),
    input
  );
}
