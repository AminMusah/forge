import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, curatedPlaygroundModels, playgroundChat, playgroundFrame, runInPlayground } from "../playground.mjs";
import { TRAP_MODEL, seedTrapStores, stubTrapRepo, triggerTrap } from "../trap.mjs";

export const id = "worker.recovers";
export const feature = "models";
export const layer = "gpu";
export const mode = "hosted";
export const guards = ["e016e15fa2e5b5f2c2417bf4f6914778d5168736"];
export const files = [
  "lib/browser-models/**",
  "lib/browser-transport.ts",
  "lib/playground/**",
  "components/chat/playground-view.tsx",
  "scripts/verify/playground.mjs",
  "scripts/verify/trap.mjs",
  "package.json",
];
export const asserts =
  "After a Hub model traps ONNX Runtime in the shared worker, the next model the user opens in the same tab (SegFormer in a playground) still loads and runs";
export const timeoutMs = 10 * 60_000;

export async function run({ page, evidence, stub }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const { checkShape } = await importApp("lib/output-shape.ts");
  const segformer = (await curatedPlaygroundModels()).find((c) => c.model.task === "image-segmentation");
  await stubTrapRepo(stub);
  await seedTrapStores(page, { models: defaultModels, chats: [playgroundChat(segformer.model)] });

  evidence.note("trap", await triggerTrap(page));

  // A client-side navigation: a full load would start a fresh worker and hide the bug.
  const trapIframe = await page.$('iframe[title="Generated playground"]');
  await page.getByRole("link", { name: playgroundChat(segformer.model).title }).click();
  await trapIframe.waitForElementState("hidden");
  const { output, error } = await runInPlayground(await playgroundFrame(page), FIXTURE_INPUTS["image-segmentation"]());
  await evidence.screenshot("after-trap");
  evidence.note("after the trap", error ?? "ran");
  assert.equal(error, undefined, `${segformer.model.id} failed in the same tab after ${TRAP_MODEL.id} trapped ONNX Runtime: ${error}`);
  assert.deepEqual(checkShape(segformer.shape, output), [], "SegFormer's output after the trap matches its Shape");
}
