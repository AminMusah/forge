import assert from "node:assert/strict";

import { RED, SECRET_NAME, colourModelFiles, ownModelButton, pickFolder, picture, recordRequests, withFolders } from "../local-model.mjs";
import { FIXTURE_PLAYGROUND, playgroundFrame, runInPlayground } from "../playground.mjs";

export const id = "local.open-a-folder";
export const feature = "local";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = [];
export const files = [
  "lib/browser-models/**",
  "lib/tasks.ts",
  "components/modals/open-local-model-modal.tsx",
  "components/chat/playground-view.tsx",
  "app/models/**",
  "components/sidebar/nav-main.tsx",
  "hooks/use-open-model.ts",
  "hooks/use-model-store.ts",
  "lib/conversation.ts",
  "scripts/verify/local-model.mjs",
];
export const asserts =
  "A person opens their own model from a folder: they hear about the key first and what a broken folder lacks, the page-writing AI gets the task and never the name, the page runs the model, new files take over in the same page, also after the browser cleared the old ones, and removing it leaves no file behind and sends its chat nowhere; no request ever names it";
export const timeoutMs = 5 * 60_000;

const SECRET_MESSAGE = "what did the unreleased one say";

const dialog = (page) => page.getByRole("dialog");
/** Its row on the Downloaded page. The sidebar lists its chats, whose titles hold the name too. */
const row = (page) => page.getByRole("listitem").filter({ hasText: SECRET_NAME, has: page.getByRole("button", { name: /^Free / }) });

/** Client-side, because a full load would drop ?forge-device=wasm. */
async function goToDownloaded(page) {
  await page.getByRole("link", { name: "Downloaded" }).click();
  await row(page).waitFor();
}

async function top(page) {
  const { output, error } = await runInPlayground(await playgroundFrame(page), picture(RED));
  assert.equal(error, undefined, `the model didn't run: ${error}`);
  return output[0].label;
}

export async function run({ page, context, evidence, stub }) {
  const requests = recordRequests(context);
  const asked = [];
  await stub((url) => url.pathname === "/api/codegen", (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: { code: FIXTURE_PLAYGROUND } });
  });
  const { "config.json": _config, ...unconfigured } = colourModelFiles();

  await withFolders({ unconfigured, "fruit-sorter": colourModelFiles(), retrained: colourModelFiles(["apple", "pear", "plum"]) }, async (folders) => {
    await page.goto("/models?forge-device=wasm");
    await ownModelButton(page).click();
    await dialog(page).getByText("that needs your Hugging Face token").waitFor();
    await evidence.screenshot("key");
    await dialog(page).getByRole("button", { name: "Continue without" }).click();

    await pickFolder(page, folders.unconfigured);
    await dialog(page).getByRole("alert").getByText("no config.json").waitFor();
    await evidence.screenshot("broken-folder");

    await pickFolder(page, folders["fruit-sorter"]);
    await dialog(page).getByText("Saves a copy of").waitFor();
    assert.equal(await dialog(page).getByLabel("What it does").inputValue(), "image-classification");
    assert.equal(await dialog(page).getByLabel("Name").inputValue(), "fruit-sorter");
    await dialog(page).getByLabel("Name").fill(SECRET_NAME);
    await evidence.screenshot("review");
    await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
    await dialog(page).getByRole("button", { name: "Skip and open" }).click();

    await page.waitForURL(/\/c\//);
    assert.equal(await top(page), "red");
    await evidence.screenshot("playground");
    // Not a copied link: nobody else has this model's files until it is published.
    await page.getByRole("button", { name: "Share" }).click();
    await dialog(page).getByRole("button", { name: "Sign in with Hugging Face" }).waitFor();
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await dialog(page).waitFor({ state: "detached" });
    evidence.note("what the page-writing AI was asked", asked);
    // StrictMode mounts the page twice under next dev, and the first mount's request is aborted.
    assert.ok(asked.length > 0 && asked.every(({ task }) => task === "image-classification"));
    const chat = new URL(page.url()).pathname;

    await goToDownloaded(page);
    await row(page).getByText("Only on this device").waitFor();
    await evidence.screenshot("downloaded");
    // This page has no button of its own, so this one is the sidebar's.
    await page.getByRole("button", { name: "Open your own model" }).click();
    await dialog(page).getByText("Pick the folder with your ONNX model").waitFor();
    await evidence.screenshot("from-the-sidebar");
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await dialog(page).waitFor({ state: "detached" });
    // As a browser short of disk does.
    await page.evaluate(async () => {
      const cache = await caches.open("transformers-cache");
      for (const key of await cache.keys()) if (key.url.includes("local-model.")) await cache.delete(key);
    });
    await page.getByRole("link", { name: "Hugging Face" }).click();
    await page.getByRole("heading", { name: "Models" }).waitFor();
    await goToDownloaded(page);
    await row(page).getByText("The browser cleared its files").waitFor();
    await row(page).getByRole("button", { name: "Replace files" }).click();
    await pickFolder(page, folders.retrained);
    await dialog(page).getByRole("button", { name: "Replace files" }).click();
    await dialog(page).waitFor({ state: "detached" });
    await row(page).getByText("Only on this device").waitFor();
    await page.locator(`a[href="${chat}"]`).first().click();
    assert.equal(await top(page), "apple", "the page still runs the old files");

    await goToDownloaded(page);
    await row(page).getByRole("button", { name: /^Free / }).click();
    await dialog(page).getByRole("button", { name: "Remove" }).click();
    // The open dialog hides the page behind it, so the row would seem gone at once.
    await dialog(page).waitFor({ state: "detached" });
    await row(page).waitFor({ state: "detached" });
    const left = await page.evaluate(async () => (await (await caches.open("transformers-cache")).keys()).map(({ url }) => url));
    assert.deepEqual(left.filter((url) => url.includes("local-model.")), []);
    assert.ok(!(await page.evaluate(() => localStorage.getItem("forge-models"))).includes(SECRET_NAME));

    // Its chat stays, and with no model to answer it the message must not go to a server instead.
    await page.locator(`a[href="${chat}"]`).first().click();
    await page.locator("textarea").fill(SECRET_MESSAGE);
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText("This chat's model was removed from this device").first().waitFor();
    await evidence.screenshot("removed");
  });

  assert.deepEqual(requests.told([SECRET_NAME, "local-model.", "fruit-sorter", SECRET_MESSAGE]), []);
}
