import assert from "node:assert/strict";

import { BLUE, RED, SECRET_NAME, colourModelFiles, ownModelButton, pickFolder, plainPng, recordRequests, withFolders } from "../local-model.mjs";

export const id = "local.check-my-model";
export const feature = "local";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = [];
export const files = [
  "lib/browser-models/**",
  "lib/model-check.ts",
  "lib/tasks.ts",
  "components/modals/check-model-modal.tsx",
  "components/modals/open-local-model-modal.tsx",
  "app/models/downloaded/page.tsx",
  "scripts/verify/local-model.mjs",
];
export const asserts =
  "A person's own examples are compared with what their model answers: the misses say what it answered, a picture that can't be read is not counted as a match, new files are checked with the same examples at once, and removing the model removes the examples; none of it is sent anywhere";
export const timeoutMs = 5 * 60_000;

const GREEN = [20, 200, 20];
const png = (name, buffer) => ({ name, mimeType: "image/png", buffer });

export async function run({ page, context, evidence }) {
  const requests = recordRequests(context);
  const dialog = page.getByRole("dialog");
  const expected = (n) => dialog.getByLabel(`Expected answer ${n}`);
  const result = (n) => dialog.getByRole("listitem").nth(n - 1);

  // Slow storage, so the first pictures are added before the stored examples (none yet) are read.
  await page.addInitScript(() => {
    const open = CacheStorage.prototype.open;
    CacheStorage.prototype.open = async function (name) {
      if (name === "forge-check-examples") await new Promise((resolve) => setTimeout(resolve, 1_000));
      return open.call(this, name);
    };
  });

  await withFolders({ first: colourModelFiles(), swapped: colourModelFiles(["blue", "green", "red"]) }, async (folders) => {
    await page.goto("/models?forge-device=wasm");
    await ownModelButton(page).click();
    await dialog.getByRole("button", { name: "Continue without" }).click();
    await pickFolder(page, folders.first);
    await dialog.getByLabel("Name").fill(SECRET_NAME);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();

    await dialog.getByText(`Check ${SECRET_NAME}`).waitFor();
    assert.ok(await dialog.getByRole("button", { name: "Skip and open" }).isEnabled(), "a folder can be opened without a check");
    await dialog.getByLabel("Example files").setInputFiles([png("secret-red.png", plainPng(RED)), png("secret-blue.png", plainPng(BLUE)), png("secret-green.png", plainPng(GREEN)), png("secret-broken.png", Buffer.from("no picture"))]);
    const check = dialog.getByRole("button", { name: "Check", exact: true });
    assert.ok(await check.isDisabled(), "an example without an answer can't be checked");
    await expected(1).fill("Red");
    await expected(2).fill("blue");
    await expected(3).fill("purple");
    await dialog.getByText("Not one of this model's labels.").waitFor();
    await expected(4).fill("red");
    await check.click();
    await dialog.getByText("2 of 4 match").waitFor();
    await evidence.screenshot("checked");
    assert.match(await result(1).textContent(), /Match: red/);
    assert.match(await result(3).textContent(), /Miss: the model answered “green”/);
    assert.match(await result(4).textContent(), /Not checked: That image couldn't be read/);

    await expected(3).fill("green");
    assert.equal(await dialog.getByText("of 4 match").count(), 0, "a result stayed after its example changed");
    await dialog.getByRole("button", { name: "Check", exact: true }).click();
    await dialog.getByText("3 of 4 match").waitFor();
    await dialog.getByRole("button", { name: "Close" }).click();

    // Closed, not opened: the model is still there, and its new files are checked at once.
    await page.getByRole("link", { name: "Downloaded" }).click();
    const row = page.getByRole("listitem").filter({ hasText: SECRET_NAME, has: page.getByRole("button", { name: /^Free / }) });
    await row.getByRole("button", { name: "Replace files" }).click();
    await pickFolder(page, folders.swapped);
    await dialog.getByRole("button", { name: "Replace files" }).click();
    await dialog.getByText("1 of 4 match").waitFor();
    await evidence.screenshot("new-files");
    assert.match(await result(1).textContent(), /Miss: the model answered “blue”/);
    await dialog.getByRole("button", { name: "Close" }).click();

    await row.getByRole("button", { name: "Check", exact: true }).waitFor();
    await evidence.screenshot("downloaded");
    await row.getByRole("button", { name: /^Free / }).click();
    await dialog.getByRole("button", { name: "Remove" }).click();
    await dialog.waitFor({ state: "detached" });
    await row.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(async () => (await (await caches.open("forge-check-examples")).keys()).length), 0, "the examples outlived their model");
  });

  assert.deepEqual(requests.told([SECRET_NAME, "local-model.", "secret-", "purple"]), []);
}
