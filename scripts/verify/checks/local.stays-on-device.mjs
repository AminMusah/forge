import assert from "node:assert/strict";

import { BLUE, COLOUR_CHAT, COLOUR_MODEL, RED, SECRET_NAME, picture, recordRequests, seedLocalModel } from "../local-model.mjs";
import { openPlayground, runInPlayground } from "../playground.mjs";
import { uncache } from "../trap.mjs";
import { recordWorker, workerTraffic } from "../worker-traffic.mjs";

export const id = "local.stays-on-device";
export const feature = "local";
export const layer = "ci";
// The ?forge-device=wasm hook exists only in development builds, so this runs on next dev.
export const mode = "local";
export const guards = [];
export const files = ["lib/browser-models/**", "hooks/use-model-store.ts", "lib/playground/bridge.ts", "scripts/verify/local-model.mjs", "scripts/verify/trap.mjs", "package.json"];
export const asserts =
  "A model opened from the user's own files runs from the browser's saved copy, optional files missing included: no request names it, the worker never calls it public, and once the browser has cleared the files the error says so";
export const timeoutMs = 5 * 60_000;

export async function run({ page, context, evidence }) {
  const requests = recordRequests(context);
  await recordWorker(context);
  await seedLocalModel(page);

  const url = `/c/${COLOUR_CHAT.id}?forge-device=wasm`;
  const frame = await openPlayground(page, url);
  for (const [colour, label] of [[RED, "red"], [BLUE, "blue"]]) {
    const { output, error } = await runInPlayground(frame, picture(colour));
    assert.equal(error, undefined, `the local model didn't run: ${error}`);
    evidence.note(label, output);
    assert.equal(output[0].label, label);
  }
  const answers = (await workerTraffic(page)).flatMap((job) => job.answers.map(({ type }) => type));
  assert.ok(answers.includes("result"));
  assert.ok(!answers.includes("served"), "the worker said the Hub serves this model, so its runs would be shared");

  await uncache(page, COLOUR_MODEL.filesId);
  const gone = await runInPlayground(await openPlayground(page, url), picture(RED));
  evidence.note("files cleared", gone);
  assert.equal(gone.code, "files-gone");

  assert.ok(requests.all.length > 0, "no request was recorded");
  assert.deepEqual(requests.told([COLOUR_MODEL.id, SECRET_NAME]), []);
}
