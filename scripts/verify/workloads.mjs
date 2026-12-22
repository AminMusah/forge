import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { HARNESS_ROOT, importApp } from "./harness.mjs";

const sha = (content) => createHash("sha256").update(content).digest("hex").slice(0, 16);
const fileSha = (url) => sha(fs.readFileSync(path.join(HARNESS_ROOT, "public", url)));

/** What each standard run does, as one hash per piece of work: its input, its files, its repeats and the pipeline options lib/tasks.ts adds. */
export async function workloadLedger() {
  const { hfTasks, taskSpec } = await importApp("lib/tasks.ts");
  const { workloadFor } = await importApp("lib/benchmark/workloads.ts");
  const ledger = {};
  for (const task of hfTasks) {
    const work = workloadFor(task);
    if (!work) continue;
    const { image, audio } = work.input ?? {};
    const files = [image, audio].filter(Boolean).map(fileSha);
    const spec = taskSpec(task);
    const options = spec.surface === "playground" ? spec.playground.runDefaults : undefined;
    ledger[work.workload === "chat-v1" ? work.workload : `${work.workload} ${task}`] = sha(JSON.stringify([work, files, options]));
  }
  return ledger;
}
