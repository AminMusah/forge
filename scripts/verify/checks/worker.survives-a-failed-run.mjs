import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, openPlayground, playgroundFrame, runInPlayground } from "../playground.mjs";
import { CHANNEL_CHAT, CHANNEL_MODEL, REFUSING_CHAT, REFUSING_MODEL, channelRepoFiles, refusingRepoFiles, seedOpenedModel, stubHubRepo } from "../trap.mjs";

export const id = "worker.survives-a-failed-run";
export const feature = "models";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = ["a2f105e1e6f3100f6cc0ae0ef8eadf1c307fdef6"];
export const files = [
  "lib/browser-models/**",
  "lib/playground/bridge.ts",
  "components/chat/playground-view.tsx",
  "scripts/verify/playground.mjs",
  "scripts/verify/trap.mjs",
  "package.json",
];
export const asserts =
  "After a model's run fails with an ordinary ONNX Runtime error, the next model the user opens in the same tab still loads and runs";
export const timeoutMs = 5 * 60_000;

export async function run({ page, evidence, stub }) {
  await stubHubRepo(stub, REFUSING_MODEL.id, refusingRepoFiles());
  await stubHubRepo(stub, CHANNEL_MODEL.id, channelRepoFiles());
  const { defaultModels } = await importApp("lib/models.ts");
  await seedOpenedModel(page, CHANNEL_MODEL, { models: [...defaultModels, REFUSING_MODEL], chats: [REFUSING_CHAT, CHANNEL_CHAT] });

  const input = FIXTURE_INPUTS[CHANNEL_MODEL.task]();
  const refused = await runInPlayground(await openPlayground(page, `/c/${REFUSING_CHAT.id}?forge-device=wasm`), input);
  evidence.note("the failed run", refused.error);
  assert.match(refused.error ?? "it ran", /Reshape/, "the fixture has to fail inside its session");

  // A client-side navigation: a full load would start a fresh worker and hide the bug.
  const refusedIframe = await page.$('iframe[title="Generated playground"]');
  await page.getByRole("link", { name: CHANNEL_CHAT.title }).click();
  await refusedIframe.waitForElementState("hidden");
  const { output, error } = await runInPlayground(await playgroundFrame(page), input);
  await evidence.screenshot("after-the-failed-run");
  evidence.note("the next model", error ?? "ran");
  assert.equal(error, undefined, `${CHANNEL_MODEL.id} failed in the same tab after ${REFUSING_MODEL.id}'s run failed: ${error}`);
  assert.ok(output.length > 0, "the next model returned nothing");
}
