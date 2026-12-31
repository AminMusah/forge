import assert from "node:assert/strict";

import { fitsPhones } from "../dialogs.mjs";
import { USERNAME, fakeHub } from "../fake-hub.mjs";
import { COLOUR_CHAT, COLOUR_MODEL, SECRET_NAME, colourModelFiles, pickFolder, seedLocalModel, withFolders } from "../local-model.mjs";

export const id = "sharing.manage";
export const feature = "sharing";
export const layer = "ci";
export const mode = "hosted";
export const guards = [];
export const files = [
  "lib/sharing/**",
  "hooks/use-share-store.ts",
  "components/modals/share-model-modal.tsx",
  "components/sharing/**",
  "app/models/downloaded/page.tsx",
  "scripts/verify/dialogs.mjs",
  "scripts/verify/fake-hub.mjs",
  "scripts/verify/local-model.mjs",
];
export const asserts =
  "New files and a new test page stay on the device until Update shared copy, which replaces what Forge published in one commit and leaves the owner's README and own files alone; a stopped update changes nothing; removing the model from Forge leaves the shared copy public and says so; Stop sharing deletes it after a confirm, only as its owner, and its link then says so; every step can be reached on a phone";
export const timeoutMs = 3 * 60_000;

const NAME = `${USERNAME}/fruit-sorter`;
const OWN_CARD = "---\nlicense: mit\n---\nThe owner's own words";

export async function run({ page, evidence, stub }) {
  const hub = await fakeHub(stub);
  const version = COLOUR_CHAT.messages.at(-1);
  const published = { ...colourModelFiles(), "old-only.json": "{}", "README.md": OWN_CARD, "forge.json": "{}", "forge/page.tsx": version.content };
  hub.put(NAME, { ...published, "LICENSE.txt": "added by the owner" });
  const repo = hub.repos.get(NAME);
  await seedLocalModel(page);
  const share = { repo: NAME, revision: repo.revision, paths: Object.keys(published), filesId: COLOUR_MODEL.filesId, chatId: COLOUR_CHAT.id, versionId: version.id };
  const seedShare = (repo) =>
    page.evaluate(({ id, share }) => localStorage.setItem("forge-shares", JSON.stringify({ state: { shares: { [id]: share } }, version: 1 })), { id: COLOUR_MODEL.id, share: { ...share, repo } });
  await seedShare(NAME);

  const dialog = page.getByRole("dialog");
  const manage = page.getByRole("button", { name: "Manage sharing" });
  const update = dialog.getByRole("button", { name: "Update shared copy" });
  const newer = page.getByText("Your copy here is newer");
  const signIn = dialog.getByRole("button", { name: "Sign in with Hugging Face" });

  await page.goto("/models/downloaded");
  await page.getByRole("link", { name: new RegExp(`/m/${NAME}$`) }).waitFor();
  assert.equal(await newer.count(), 0);
  await manage.click();
  await dialog.getByText("Visitors get the same copy").waitFor();
  await fitsPhones({ page, evidence }, "up-to-date");
  assert.equal(await update.count(), 0);
  await dialog.getByRole("button", { name: "Done" }).click();

  await withFolders({ retrained: colourModelFiles(["apple", "pear", "plum"]) }, async ({ retrained }) => {
    await page.getByRole("button", { name: "Replace files" }).click();
    await pickFolder(page, retrained);
    await dialog.getByRole("button", { name: "Replace files" }).click();
    await dialog.waitFor({ state: "detached" });
  });
  await newer.waitFor();
  await evidence.screenshot("downloaded");
  assert.deepEqual(hub.calls, [], "a change was sent before the owner asked for it");

  await manage.click();
  await fitsPhones({ page, evidence }, "changed");
  await update.click();
  await signIn.waitFor();
  await fitsPhones({ page, evidence }, "sign-in");
  await signIn.click();
  await update.waitFor();
  const before = repo.revision;
  const release = hub.holdCommits();
  await update.click();
  while (!hub.calls.some((call) => call.endsWith("/commit/main"))) await page.waitForTimeout(50);
  await fitsPhones({ page, evidence }, "updating");
  await dialog.getByRole("button", { name: "Stop", exact: true }).click();
  await update.waitFor();
  assert.equal(repo.revision, before);
  hub.dropHeld = true;
  release();
  await page.waitForTimeout(200);
  hub.dropHeld = false;

  await update.click();
  await dialog.getByText("Visitors get the same copy").waitFor();
  assert.notEqual(repo.revision, before);
  assert.match(repo.files["config.json"].toString(), /apple/);
  assert.equal(repo.files["README.md"].toString(), OWN_CARD, "the owner's README was replaced");
  assert.ok("LICENSE.txt" in repo.files, "a file the owner added was deleted");
  assert.ok(!("old-only.json" in repo.files), "a file of the old copy is still shared");
  assert.equal(repo.files["forge/page.tsx"].toString(), version.content);
  assert.ok(!Object.values(repo.files).some((body) => body.includes(SECRET_NAME)));
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await newer.count(), 0);

  await page.evaluate(({ chatId }) => {
    const stored = JSON.parse(localStorage.getItem("forge-chats"));
    stored.state.chats.find(({ id }) => id === chatId).messages.push({ id: "verify-second-version", role: "assistant", content: "document.body.textContent = 'second';" });
    localStorage.setItem("forge-chats", JSON.stringify(stored));
  }, { chatId: COLOUR_CHAT.id });
  await page.reload();
  await newer.waitFor();
  await manage.click();
  await update.click();
  await dialog.getByText("Visitors get the same copy").waitFor();
  assert.match(repo.files["forge/page.tsx"].toString(), /second/);

  const stop = dialog.getByRole("button", { name: "Stop sharing" });
  await stop.click();
  await dialog.getByText(`This deletes huggingface.co/${NAME} for good`).waitFor();
  await fitsPhones({ page, evidence }, "confirm");
  await dialog.getByRole("button", { name: "Keep sharing" }).click();
  assert.ok(hub.repos.has(NAME));
  await dialog.getByRole("button", { name: "Done" }).click();

  // Someone else's model, as after switching accounts.
  await seedShare("another-user/fruit-sorter");
  await page.reload();
  await manage.click();
  await stop.click();
  await stop.click();
  await dialog.getByRole("alert").getByText("this model belongs to another-user").waitFor();
  assert.ok(!hub.calls.includes("DELETE /api/repos/delete"));

  await seedShare(NAME);
  await page.reload();
  await manage.click();
  await stop.click();
  await stop.click();
  await signIn.click();
  await dialog.getByText(`/m/${NAME}`).waitFor();
  await stop.click();
  await stop.click();
  await dialog.waitFor({ state: "detached" });
  assert.ok(!hub.repos.has(NAME), "the shared copy is still there");
  await page.getByText("Only on this device").waitFor();
  await page.goto(`/m/${NAME}`);
  await page.getByRole("heading", { name: "This model is no longer shared" }).waitFor();

  hub.put(NAME, published);
  await seedShare(NAME);
  await page.goto("/models/downloaded");
  await page.getByRole("button", { name: /^Free / }).click();
  await dialog.getByText(`The shared copy stays public at huggingface.co/${NAME}`).waitFor();
  await evidence.screenshot("remove");
  await dialog.getByRole("button", { name: "Remove" }).click();
  await dialog.waitFor({ state: "detached" });
  await manage.waitFor({ state: "detached" });
  assert.ok(hub.repos.has(NAME), "removing it from Forge deleted the shared copy");
}
