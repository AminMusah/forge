import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { playgroundChat } from "../playground.mjs";

export const id = "api.error-envelope";
export const feature = "api";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["c783e0e84349ff2d22ec656547fc27ae1128549a", "38f7b9e45622a8c4aaa0e273319233b963bcf808"];
export const files = [
  "app/api/codegen/route.ts",
  "lib/playground/codegen-client.ts",
  "components/chat/playground-view.tsx",
  "lib/forge-error.ts",
  "lib/api/**",
];
export const asserts =
  "When a playground's codegen is refused by the edge (a 403 HTML page or a 403 {error:{message}}), the user reads a specific try-again message, never [object Object], a JSON parse error or a bare 'failed'; when our route says the free allowance is spent (402), the user gets the wall with its way out";

const EDGE_REJECTIONS = {
  "edge-html": {
    status: 403,
    contentType: "text/html",
    body: "<!DOCTYPE html><html><head><title>403 Forbidden</title></head><body><h1>Forbidden</h1></body></html>",
  },
  "edge-json": {
    status: 403,
    contentType: "application/json",
    body: JSON.stringify({ error: { message: "Forbidden" } }),
  },
};

const NEVER_SHOWN = [/\[object Object\]/, /Unexpected token/i, /is not valid JSON/i, /\bfailed\b/i];

/** Playground chats holding only the user's request, so opening one generates its first version. */
async function seedRequests(context, model, names) {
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

async function pageText(page) {
  return (await page.locator("body").innerText()).replace(/\s+/g, " ");
}

export async function run({ page, context, evidence, stub }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const { failureMessage } = await importApp("lib/forge-error.ts");
  const model = defaultModels.find((m) => m.task === "object-detection" && m.runtime === "browser");
  const scenarios = [...Object.keys(EDGE_REJECTIONS), "allowance-spent"];
  await seedRequests(context, model, scenarios);

  let scenario = null;
  await stub(
    (url) => url.pathname === "/api/codegen",
    (route) => (EDGE_REJECTIONS[scenario] ? route.fulfill(EDGE_REJECTIONS[scenario]) : route.continue())
  );

  for (scenario of Object.keys(EDGE_REJECTIONS)) {
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/codegen");
    await page.goto(`/c/verify-${scenario}`);
    await answered;
    const shown = page.getByText(/Too many requests/i).or(page.getByText(failureMessage("edge-rejected", "")));
    const saw = await shown.first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
    const text = await pageText(page);
    await evidence.screenshot(scenario);
    evidence.note(scenario, text.slice(0, 400));
    for (const pattern of NEVER_SHOWN) assert.doesNotMatch(text, pattern, `${scenario}: the playground showed ${pattern}`);
    assert.ok(saw, `${scenario}: a 403 from the edge should read as a specific try-again message; the page says: ${text.slice(0, 300)}`);
  }

  scenario = "allowance-spent";
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/codegen");
  await page.goto(`/c/verify-${scenario}`);
  const response = await answered;
  if (response.status() !== 402) {
    throw new Error(`/api/codegen answered ${response.status()}, not 402: this server has a codegen credential (FORGE_FREE_CODEGEN in .env?), so the allowance wall can't be reached`);
  }
  const wall = page.getByRole("button", { name: /Add (a codegen provider|your Hugging Face token)/ });
  const walled = await wall.first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const text = await pageText(page);
  await evidence.screenshot(scenario);
  evidence.note(scenario, text.slice(0, 400));
  for (const pattern of NEVER_SHOWN) assert.doesNotMatch(text, pattern, `${scenario}: the playground showed ${pattern}`);
  assert.ok(walled, `${scenario}: our route's 402 should put up the allowance wall with a way out; the page says: ${text.slice(0, 300)}`);
}
