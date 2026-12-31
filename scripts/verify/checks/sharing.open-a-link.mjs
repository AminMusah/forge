import assert from "node:assert/strict";

import { pretendStore } from "../benchmark-server.mjs";
import { REVISIONS, USERNAME, fakeHub } from "../fake-hub.mjs";
import { pretendWebGPU, settle } from "../layout.mjs";
import { RED, colourModelFiles, picture } from "../local-model.mjs";
import { FIXTURE_PLAYGROUND, playgroundFrame, runInPlayground } from "../playground.mjs";

export const id = "sharing.open-a-link";
export const feature = "sharing";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = [];
export const files = [
  "app/m/**",
  "components/sharing/**",
  "components/modals/benchmark-modal.tsx",
  "lib/sharing/**",
  "lib/browser-models/**",
  "lib/benchmark/share-runs.ts",
  "hooks/use-model-store.ts",
  "hooks/use-chat-store.ts",
  "scripts/verify/fake-hub.mjs",
  "scripts/verify/local-model.mjs",
];
export const asserts =
  "A shared link says what the model is before anything is downloaded or kept, then runs it on its own test page at the version last published, and the next visit goes straight back; an updated model is offered again, a chat model opens a chat, no run of it reaches the benchmark though the same model from search does, and a link that is no longer shared, wasn't made by Forge, can't be reached or can't run here says so";
export const timeoutMs = 4 * 60_000;

const NAME = `${USERNAME}/fruit-sorter`;
const CHAT = `${USERNAME}/small-talk`;
const card = "---\nlicense: mit\n---\n";
const version = (labels) => ({
  ...colourModelFiles(labels),
  "README.md": card,
  "forge.json": JSON.stringify({ v: 1, task: "image-classification", dtype: "q8" }),
  "forge/page.tsx": FIXTURE_PLAYGROUND,
});
/** Longer than a record takes to leave the page. */
const QUIET_MS = 1_000;

export async function run({ page, context, evidence, stub }) {
  const hub = await fakeHub(stub);
  hub.put(NAME, version(["red", "green", "blue"]));
  hub.put(CHAT, { "config.json": "{}", "onnx/model_q4.onnx": "x", "README.md": card, "forge.json": JSON.stringify({ v: 1, task: "text-generation", dtype: "q4" }) });
  hub.put(`${USERNAME}/plain`, colourModelFiles());
  const records = [];
  await stub(/\/api\/runs$/, (route) => {
    records.push(route.request().postDataJSON());
    return route.fulfill({ json: { result: "stored" } });
  });
  await pretendStore(context);
  await pretendWebGPU(context);
  await page.goto("/icon.svg");
  await page.evaluate(() => localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer: "on" }, version: 1 })));

  const visit = (name) => page.goto(`/m/${name}?forge-device=wasm`);
  const tryIt = page.getByRole("button", { name: "Try it", exact: true });
  const read = () => hub.calls.filter((call) => call.startsWith("READ"));
  const top = async () => {
    const { output, error } = await runInPlayground(await playgroundFrame(page), picture(RED));
    assert.equal(error, undefined, `the model didn't run: ${error}`);
    return output[0].label;
  };

  await visit(NAME);
  await tryIt.waitFor();
  for (const text of [`Shared by ${USERNAME}`, "MIT", "What you give it isn't sent anywhere", "View or report it on Hugging Face"]) await page.getByText(text).first().waitFor();
  assert.deepEqual([...new Set(read().map((call) => call.split(" ").at(-1)))].sort(), ["forge.json", "forge/page.tsx"], "the model was read before Try it");
  const kept = await page.evaluate(async () => ({ chats: localStorage.getItem("forge-chats"), models: localStorage.getItem("forge-models"), files: (await (await caches.open("transformers-cache")).keys()).length }));
  assert.ok(![kept.chats, kept.models].some((stored) => stored?.includes("fruit-sorter")) && kept.files === 0, "the model was kept before Try it");
  for (const [label, size] of Object.entries({ intro: { width: 1280, height: 800 }, "intro-phone": { width: 390, height: 844 }, "intro-short": { width: 390, height: 480 } })) {
    await page.setViewportSize(size);
    await settle(page);
    await evidence.screenshot(label);
    await tryIt.scrollIntoViewIfNeeded();
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await tryIt.click();
  await page.waitForURL(/\/c\//);
  const chat = page.url();
  assert.equal(await top(), "red");
  await evidence.screenshot("playground");
  assert.deepEqual(read().filter((call) => !call.includes(`@${REVISIONS[0]} `)), [], "a file was read at another version");

  await visit(NAME);
  await page.waitForURL(chat);
  await page.waitForTimeout(QUIET_MS);
  assert.deepEqual(records, [], "a run from a shared link reached the benchmark");

  hub.put(NAME, version(["apple", "pear", "plum"]));
  await visit(NAME);
  await page.getByText("Its owner has updated it").waitFor();
  await evidence.screenshot("updated");
  await tryIt.click();
  await page.waitForURL((url) => url.pathname.startsWith("/c/") && url.href !== chat);
  assert.equal(await top(), "apple", "the page runs the version from before the update");
  const versions = await page.evaluate(async () => [...new Set((await (await caches.open("transformers-cache")).keys()).map(({ url }) => /fruit-sorter\/resolve\/([^/]+)/.exec(url)?.[1]).filter(Boolean))]);
  assert.deepEqual(versions, [REVISIONS[3]], "files of another version are kept");

  await visit(CHAT);
  await page.getByRole("button", { name: "Try it in a chat" }).click();
  await page.waitForURL(/\/c\//);
  await page.locator("textarea").waitFor();

  for (const [name, says] of [[`${USERNAME}/deleted`, "This model is no longer shared"], [`${USERNAME}/plain`, "This model wasn't shared from Forge"]]) {
    await visit(name);
    await page.getByRole("heading", { name: says }).waitFor();
    await evidence.screenshot(name.split("/")[1]);
  }

  // The same model, opened from a search: the benchmark does count that.
  const own = await page.evaluate((id) => {
    const stored = JSON.parse(localStorage.getItem("forge-models"));
    delete stored.state.opened[id].revision;
    localStorage.setItem("forge-models", JSON.stringify(stored));
    return JSON.parse(localStorage.getItem("forge-chats")).state.chats.find(({ modelId }) => modelId === id).id;
  }, NAME);
  assert.deepEqual(records, []);
  await page.goto(`/c/${own}?forge-device=wasm`);
  await top();
  await page.waitForTimeout(QUIET_MS);
  assert.deepEqual(records.map(({ modelId }) => modelId), [NAME], "this check can't see a record that is sent");

  const other = await context.browser().newContext({ baseURL: new URL(page.url()).origin });
  try {
    const plain = await other.newPage();
    await other.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined }));
    let reachable = false;
    await other.route(/^https:\/\/huggingface\.co\//, (route) => {
      if (!reachable) return route.abort();
      const path = new URL(route.request().url()).pathname;
      const headers = { "access-control-allow-origin": "*" };
      const { files, revision } = hub.repos.get(NAME);
      if (path.startsWith("/api/")) return route.fulfill({ headers, json: { id: NAME, sha: revision, siblings: Object.entries(files).map(([rfilename, body]) => ({ rfilename, size: body.length })) } });
      return route.fulfill({ headers, body: files[path.split(`/${revision}/`)[1]] });
    });
    await plain.goto(`/m/${NAME}`);
    await plain.getByRole("heading", { name: "Couldn't reach Hugging Face" }).waitFor();
    reachable = true;
    await plain.getByRole("button", { name: "Try again" }).click();
    await plain.getByText("This browser can't run it. Open it in Chrome or Edge.").waitFor();
    assert.equal(await plain.getByRole("button", { name: "Try it" }).count(), 0);
  } finally {
    await other.close();
  }
}
