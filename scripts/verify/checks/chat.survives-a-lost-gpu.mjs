import assert from "node:assert/strict";

import { openBrowserChat, send, tokenCount } from "../chat.mjs";

export const id = "chat.survives-a-lost-gpu";
export const feature = "chat";
export const layer = "gpu";
export const mode = "hosted";
export const guards = ["105ef75211e3c7837d8633bcea2120dda4e5631d"];
export const files = ["app/layout.tsx", "lib/browser-models/**", "lib/browser-transport.ts", "lib/conversation.ts", "lib/forge-error.ts", "hooks/use-conversation.ts", "scripts/verify/chat.mjs"];
export const asserts =
  "When the GPU goes away in the middle of an on-device reply, the chat says so in plain words, off the Send button, and the next message gets its reply; a GPU that went away between messages is named too; when the browser then withholds the GPU after more crashes, the chat says that, and never that the browser has no WebGPU";
export const timeoutMs = 10 * 60_000;

const LOAD_MS = 5 * 60_000;

/** Unlike send(), expects no Stop button: without a GPU a message can fail at once. */
async function ask(page, text) {
  await page.getByRole("textbox").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

async function says(page, evidence, name, pattern) {
  const shown = await page.getByText(pattern).first().waitFor({ timeout: 60_000 }).then(() => true, () => false);
  await evidence.screenshot(name);
  const text = await page.locator("[data-sonner-toast]").allInnerTexts();
  assert.ok(shown, `${name}: the chat says ${JSON.stringify(text)}`);
  assert.doesNotMatch(text.join(" "), /OrtRun|mapAsync|doesn't support/, name);
}

export async function run({ page, context, evidence }) {
  const browser = (await context.browser()?.newBrowserCDPSession()) ?? (await context.newCDPSession(page));
  const crash = () => browser.send("Browser.crashGpuProcess");
  await openBrowserChat(page);
  await send(page, "Write a long story about a lighthouse keeper.");
  for (const end = Date.now() + LOAD_MS; (await tokenCount(page, { job: 0 })) < 3; ) {
    assert.ok(Date.now() < end, "the first reply never started");
    await page.waitForTimeout(200);
  }
  await crash();
  await says(page, evidence, "gpu-lost", /The GPU stopped responding/);

  await send(page, "Say hello in one short sentence.");
  await page.getByRole("button", { name: "Send message" }).waitFor({ timeout: LOAD_MS });
  assert.ok((await tokenCount(page, { job: 1 })) > 0, "no reply after the GPU came back");

  // Chrome withholds the GPU from pages after repeated crashes.
  for (let i = 0; i < 2; i++) {
    await crash();
    await page.waitForTimeout(1_500);
  }
  assert.equal(await page.evaluate(async () => Boolean(await navigator.gpu.requestAdapter())), false, "Chrome still gives a GPU, so this run proved nothing");
  await ask(page, "Say hello again.");
  await says(page, evidence, "gpu-lost-while-idle", /The GPU stopped responding/);
  await ask(page, "And again.");
  await says(page, evidence, "gpu-withheld", /isn't giving Forge a GPU/);
}
