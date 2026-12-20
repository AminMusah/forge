import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { FIXTURE_INPUTS, curatedPlaygroundModels, openPlayground, runInPlayground, seedPlaygrounds } from "../playground.mjs";

export const id = "tasks.outputs-match-contract";
export const feature = "playground";
export const layer = "gpu";
export const mode = "hosted";
export const guards = ["12d5aab845db954998e0eed5f44bcd745d02d46d", "639640c43ccc5c27feddfd798a59212b4b5844c2"];
export const files = [
  "lib/browser-model.worker.ts",
  "lib/worker-client.ts",
  "lib/browser-transport.ts",
  "lib/audio.ts",
  "lib/output-shape.ts",
  "lib/tasks.ts",
  "lib/models.ts",
  "lib/playground/**",
  "components/chat/playground-view.tsx",
  "scripts/verify/playground.mjs",
  "scripts/verify/fixtures/**",
  "package.json",
];
export const asserts =
  "Every curated playground model, given a committed fixture through the iframe's forge.run, the bridge and the warm WebGPU worker, returns output that matches its task's Shape";
export const timeoutMs = 45 * 60_000;

// Beyond the Shape: what a playground's UI needs from these fixtures to be usable.
const EXPECTATIONS = {
  "object-detection": [
    [
      (output) => output.some((d) => d.score < 0.9),
      "no box scored under 0.9, so the pipeline's 0.9 default threshold dropped what the playground's score slider should filter (639640c)",
    ],
  ],
};

export async function run({ page, context, evidence }) {
  const { checkShape } = await importApp("lib/output-shape.ts");
  const curated = await curatedPlaygroundModels();
  const urlFor = await seedPlaygrounds(context, curated.map((c) => c.model));
  const violations = [];
  const errors = [];

  for (const { model, shape } of curated) {
    const fixture = FIXTURE_INPUTS[model.task];
    if (!fixture) {
      violations.push(`${model.task}: no fixture; add one to FIXTURE_INPUTS in scripts/verify/playground.mjs`);
      continue;
    }
    const started = Date.now();
    try {
      const frame = await openPlayground(page, urlFor(model));
      const { output, error, code } = await runInPlayground(frame, fixture());
      evidence.note(`${model.task} ms`, Date.now() - started);
      if (code === "output-contract") {
        evidence.note(model.task, error);
        violations.push(`${model.id} (${model.task}) the worker refused its output: ${error}`);
        continue;
      }
      if (error) {
        errors.push(`${model.id}: forge.run rejected: ${error}`);
        continue;
      }
      const problems = checkShape(shape, output);
      if (!problems.length) {
        for (const [holds, says] of EXPECTATIONS[model.task] ?? []) if (!holds(output)) problems.push(`output: ${says}`);
      }
      if (!problems.length && Array.isArray(output) && output.length === 0) problems.push("output: empty for the fixture");
      evidence.note(model.task, problems.length ? problems.slice(0, 5) : "matches");
      violations.push(...problems.slice(0, 5).map((p) => `${model.id} (${model.task}) ${p}`));
    } catch (error) {
      errors.push(`${model.id}: ${error.message.split("\n")[0]}`);
    }
  }

  await evidence.screenshot("last-playground");
  // A contract violation is the finding, even when another model could not run at all.
  if (violations.length) assert.fail([...violations, ...errors].join("\n"));
  if (errors.length) throw new Error(`some curated playground models did not run:\n${errors.join("\n")}`);
}
