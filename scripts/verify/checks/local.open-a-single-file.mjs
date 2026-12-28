import assert from "node:assert/strict";

import { BLUE, RED, SECRET_NAME, colourModelFiles, ownModelButton, plainPng, recordRequests } from "../local-model.mjs";
import { FIXTURE_PLAYGROUND, playgroundFrame, runInPlayground } from "../playground.mjs";

export const id = "local.open-a-single-file";
export const feature = "local";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = [];
export const files = [
  "lib/browser-models/**",
  "lib/model-check.ts",
  "components/modals/check-model-modal.tsx",
  "components/modals/open-local-model-modal.tsx",
  "scripts/verify/local-model.mjs",
];
export const asserts =
  "An image classifier that is one .onnx file runs once its user gives its labels, picture size and scaling: the wrong number of labels is refused, it opens only after an example was answered, labels in the wrong order show up as misses, and changing the settings keeps what was typed and checks the same examples again";
export const timeoutMs = 5 * 60_000;

const png = (name, colour) => ({ name, mimeType: "image/png", buffer: plainPng(colour) });

export async function run({ page, context, evidence, stub }) {
  const requests = recordRequests(context);
  await stub((url) => url.pathname === "/api/codegen", (route) => route.fulfill({ json: { code: FIXTURE_PLAYGROUND } }));
  const dialog = page.getByRole("dialog");
  const pick = (buffer) => page.getByLabel("Single model file").setInputFiles({ name: "fruit-v3.onnx", mimeType: "application/octet-stream", buffer: Buffer.from(buffer) });
  const graph = colourModelFiles()["onnx/model_quantized.onnx"];
  const save = dialog.getByRole("button", { name: "Save", exact: true });

  await page.goto("/models?forge-device=wasm");
  await ownModelButton(page).click();
  await dialog.getByRole("button", { name: "Continue without" }).click();
  await pick("not a model");
  await dialog.getByRole("alert").getByText("can't be read as an ONNX model").waitFor();
  await evidence.screenshot("broken-file");

  await pick(graph);
  await dialog.getByLabel("Name").fill(SECRET_NAME);
  await dialog.getByLabel("Labels").fill("secret-blue\nsecret-green");
  await dialog.getByText("tells 3 labels apart, and here are 2").waitFor();
  assert.ok(await save.isDisabled(), "two labels were accepted for three answers");
  await dialog.getByText("0 = secret-blue, 1 = secret-green").waitFor();
  await dialog.getByLabel("Labels").fill("secret-blue\nsecret-green\nsecret-red");
  await dialog.getByLabel("Width").fill("16");
  await dialog.getByLabel("Height").fill("16");
  await evidence.screenshot("describe");
  await save.click();

  await dialog.getByText("Check at least one before you open it").waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Skip and open" }).count(), 0, "it opened without a check");
  await dialog.getByLabel("Example files").setInputFiles([png("red.png", RED), png("blue.png", BLUE)]);
  await dialog.getByLabel("Expected answer 1").fill("secret-red");
  await dialog.getByLabel("Expected answer 2").fill("secret-blue");
  await dialog.getByRole("button", { name: "Check", exact: true }).click();
  await dialog.getByText("0 of 2 match").waitFor();
  await evidence.screenshot("wrong-order");

  await dialog.getByRole("button", { name: "Change settings" }).click();
  await pick(graph);
  assert.equal(await dialog.getByLabel("Labels").inputValue(), "secret-blue\nsecret-green\nsecret-red");
  assert.equal(await dialog.getByLabel("Width").inputValue(), "16");
  await dialog.getByLabel("Labels").fill("secret-red, secret-green, secret-blue");
  await dialog.getByRole("button", { name: "Replace files" }).click();
  await dialog.getByText("2 of 2 match").waitFor();
  await evidence.screenshot("right-order");

  await dialog.getByRole("button", { name: "Use in playground" }).click();
  await page.waitForURL(/\/c\//);
  const { output, error } = await runInPlayground(await playgroundFrame(page), { image: `data:image/png;base64,${plainPng(RED).toString("base64")}` });
  assert.equal(error, undefined, `the model didn't run: ${error}`);
  assert.equal(output[0].label, "secret-red");

  assert.deepEqual(requests.told([SECRET_NAME, "local-model.", "fruit-v3", "secret-"]), []);
}
