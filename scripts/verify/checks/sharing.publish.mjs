import assert from "node:assert/strict";

import { fitsPhones } from "../dialogs.mjs";
import { ACCESS_TOKEN, USERNAME, fakeHub } from "../fake-hub.mjs";
import { COLOUR_MODEL, SECRET_NAME, colourModelFiles, seedLocalModel } from "../local-model.mjs";
import { FIXTURE_PLAYGROUND } from "../playground.mjs";

export const id = "sharing.publish";
export const feature = "sharing";
export const layer = "ci";
export const mode = "hosted";
export const guards = [];
export const files = [
  "lib/sharing/**",
  "lib/browser-models/local-store.ts",
  "hooks/use-share-store.ts",
  "components/modals/share-model-modal.tsx",
  "app/oauth/**",
  "app/models/downloaded/page.tsx",
  "next.config.ts",
  "package.json",
  "scripts/verify/dialogs.mjs",
  "scripts/verify/fake-hub.mjs",
  "scripts/verify/local-model.mjs",
];
export const asserts =
  "Sharing one's own model puts its files, test page and licence in one's own Hugging Face account, private until all have arrived: nothing about it is sent before Publish, the examples never are, the sign-in never reaches Forge's server, a taken name asks for another, a stopped upload is deleted again, and every step can be reached on a phone";
export const timeoutMs = 3 * 60_000;

const EXAMPLE = "a private example answer";

export async function run({ page, context, baseURL, evidence, stub }) {
  const hub = await fakeHub(stub);
  const toForge = [];
  const named = [];
  context.on("request", (request) => {
    const sent = [request.url(), request.postData() ?? "", JSON.stringify(request.headers())].join("\n");
    if (request.url().startsWith(baseURL)) toForge.push(sent);
    if ([SECRET_NAME, encodeURIComponent(SECRET_NAME), COLOUR_MODEL.id, "Unreleased"].some((secret) => sent.includes(secret))) named.push(`${request.method()} ${request.url()}`);
  });
  await seedLocalModel(page);
  await page.evaluate(
    async ({ id, answer }) => {
      const form = new FormData();
      form.append("input", new File(["a private example picture"], "private-example.png"));
      form.append("expected", answer);
      await (await caches.open("forge-check-examples")).put(`https://forge.invalid/${id}`, new Response(form));
    },
    { id: COLOUR_MODEL.id, answer: EXAMPLE }
  );

  const dialog = page.getByRole("dialog");
  const share = page.getByRole("button", { name: "Share", exact: true });
  const signIn = dialog.getByRole("button", { name: "Sign in with Hugging Face" });
  const publish = dialog.getByRole("button", { name: `Publish to huggingface.co/${USERNAME}` });

  await page.goto("/models/downloaded");
  await share.click();
  await signIn.waitFor();
  await fitsPhones({ page, evidence }, "sign-in");
  hub.refuseSignIn = true;
  await signIn.click();
  await dialog.getByRole("alert").getByText("You didn't give Forge access").waitFor();
  await page.waitForURL("**/models/downloaded");

  await signIn.click();
  await dialog.getByLabel("Public name").waitFor();
  assert.equal(hub.scope, "openid profile contribute-repos", "Forge asked for more than it needs");
  assert.equal(await dialog.getByLabel("Public name").inputValue(), "Unreleased-Fruit-Sorter");
  assert.ok(await publish.isDisabled(), "it could be published without a licence");
  await dialog.getByLabel("Licence").selectOption("cc-by-4.0");
  assert.ok(await publish.isDisabled(), "it could be published without the right to");
  await dialog.getByRole("checkbox").check();
  await fitsPhones({ page, evidence }, "form");
  assert.deepEqual(named, [], "the model was named before it was published");
  assert.ok(!hub.calls.some((call) => call.includes("/api/")), "something was published before Publish");

  hub.repos.set(`${USERNAME}/taken`, { visibility: "public", files: {}, revision: null });
  await dialog.getByLabel("Public name").fill("taken");
  await publish.click();
  await dialog.getByRole("alert").getByText("already have a model with this name").waitFor();
  assert.ok(hub.repos.has(`${USERNAME}/taken`), "the model that has the name was deleted");

  const repo = `${USERNAME}/fruit-sorter`;
  await dialog.getByLabel("Public name").fill("fruit sorter");
  await dialog.getByText(`huggingface.co/${repo}`, { exact: true }).waitFor();
  const release = hub.holdCommits();
  await publish.click();
  await dialog.getByRole("button", { name: "Stop" }).waitFor();
  while (!hub.calls.includes(`POST /api/models/${repo}/commit/main`)) await page.waitForTimeout(50);
  assert.equal(hub.repos.get(repo).visibility, "private", "it was public before its files had arrived");
  await fitsPhones({ page, evidence }, "uploading");
  await dialog.getByRole("button", { name: "Stop" }).click();
  await publish.waitFor();
  while (hub.repos.has(repo)) await page.waitForTimeout(50);
  release();
  assert.ok(!hub.calls.some((call) => call.endsWith("/settings")), "a stopped upload was made public");

  await publish.click();
  await dialog.getByText("is shared").waitFor();
  await fitsPhones({ page, evidence }, "shared");
  const { visibility, files } = hub.repos.get(repo);
  assert.equal(visibility, "public");
  const own = colourModelFiles();
  assert.deepEqual(Object.keys(files).sort(), [...Object.keys(own), "README.md", "forge.json", "forge/page.tsx"].sort());
  for (const [path, body] of Object.entries(own)) assert.ok(files[path].equals(Buffer.from(body)), `${path} changed on the way`);
  assert.equal(files["forge/page.tsx"].toString(), FIXTURE_PLAYGROUND);
  assert.deepEqual(JSON.parse(files["forge.json"]), { v: 1, task: "image-classification", dtype: "q8" });
  assert.match(files["README.md"].toString(), /^---\nlicense: cc-by-4\.0\n/);
  const published = Object.values(files).map(String).join("\n");
  for (const secret of [EXAMPLE, "private example picture", "private-example", SECRET_NAME, COLOUR_MODEL.id]) assert.ok(!published.includes(secret), `"${secret}" was published`);

  await dialog.getByRole("button", { name: "Done" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Manage sharing" }).click();
  await dialog.getByText(`/m/${repo}`).waitFor();

  assert.ok(toForge.length > 0, "no request was recorded");
  assert.ok(!toForge.some((sent) => sent.includes(ACCESS_TOKEN)), "the sign-in reached Forge's server");
}
