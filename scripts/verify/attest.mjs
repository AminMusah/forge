#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { ROOT, headLabel, importApp, loadChecks, mkdirp, normalizedSource } from "./harness.mjs";

const USAGE = `Usage:
  node scripts/verify/attest.mjs
      Run the gpu layer on this machine (system Chrome, WebGPU, warm profile). When every gating gpu
      check passes, write scripts/verify/attestation.json, which is committed.
  node scripts/verify/attest.mjs --check
      Exit 1 when attestation.json does not match what the gpu layer would run today: the
      transformers.js version, the curated browser models and their dtypes, or the worker and
      task registry sources changed since a GPU last ran them. CI runs this (pnpm check:attested).`;

const ATTESTATION_PATH = path.join(import.meta.dirname, "attestation.json");
const ATTESTED_SOURCES = ["lib/browser-models/worker.ts", "lib/tasks.ts"];

const { values: opts } = parseArgs({ options: { check: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}

/** What a GPU run vouches for. Any change to it means no GPU has run the current code. */
async function attestationKey() {
  const { env } = await import("@huggingface/transformers");
  const [{ defaultModels }, { loadSpecFor }] = await Promise.all([importApp("lib/models.ts"), importApp("lib/browser-models/index.ts")]);
  return {
    transformers: env.version,
    models: defaultModels
      .filter((m) => m.runtime === "browser")
      .map((m) => {
        const { modelId, task, dtype } = loadSpecFor(m);
        return { modelId, task, dtype };
      }),
    sources: Object.fromEntries(
      ATTESTED_SOURCES.map((file) => [file, `sha256:${createHash("sha256").update(normalizedSource(path.join(ROOT, file))).digest("hex")}`])
    ),
  };
}

function readAttestation() {
  try {
    return JSON.parse(fs.readFileSync(ATTESTATION_PATH, "utf8"));
  } catch {
    return null;
  }
}

function differences(expected, actual) {
  if (!actual) return ["scripts/verify/attestation.json is missing"];
  const problems = [];
  if (expected.transformers !== actual.transformers) problems.push(`transformers.js is ${expected.transformers}, attested ${actual.transformers}`);
  const models = (key) => new Map(key.models.map((m) => [m.modelId, JSON.stringify(m)]));
  const want = models(expected);
  const have = models(actual);
  for (const [id, spec] of want) if (have.get(id) !== spec) problems.push(`${id} ${spec} was never attested`);
  for (const id of have.keys()) if (!want.has(id)) problems.push(`${id} is attested but no longer curated`);
  for (const [file, hash] of Object.entries(expected.sources)) {
    if (actual.sources?.[file] !== hash) problems.push(`${file} changed since a GPU last ran it`);
  }
  return problems;
}

const key = await attestationKey();

if (opts.check) {
  const attested = readAttestation();
  const problems = differences(key, attested?.key);
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    console.error("Run the gpu layer on a machine with a GPU and commit the result: node scripts/verify/attest.mjs");
    process.exit(1);
  }
  console.log(`attestation.json is current (${attested.gpu.vendor} ${attested.gpu.architecture}, ${attested.at})`);
  process.exit(0);
}

const head = headLabel();
const gpuChecks = (await loadChecks()).filter((c) => c.layer === "gpu");
const json = path.join(mkdirp(path.join(ROOT, ".verify", "attest")), "report.json");
fs.rmSync(json, { force: true });
spawnSync(process.execPath, [path.join(import.meta.dirname, "run.mjs"), ...gpuChecks.map((c) => c.id), "--gpu", "--json", json], { cwd: ROOT, stdio: "inherit" });
const report = fs.existsSync(json) ? JSON.parse(fs.readFileSync(json, "utf8")) : null;
const passed = report?.checks.filter((c) => c.status === "pass").map((c) => c.id) ?? [];
// A non-gating check is red until the change it waits for lands; it must not block vouching for the rest.
const missing = gpuChecks.filter((c) => c.gating && !passed.includes(c.id)).map((c) => c.id);
if (!report?.gpu?.adapter || missing.length) {
  console.error(`not attested: ${report?.gpu?.adapter ? `${missing.join(", ")} did not pass` : "no WebGPU adapter"}`);
  process.exit(1);
}
if (headLabel() !== head) {
  console.error(`not attested: the checkout changed during the run (${head} to ${headLabel()}); run it again`);
  process.exit(1);
}
fs.writeFileSync(
  ATTESTATION_PATH,
  `${JSON.stringify(
    {
      key,
      gpu: { vendor: report.gpu.vendor, architecture: report.gpu.architecture },
      checks: passed,
      head,
      at: new Date().toISOString().slice(0, 10),
    },
    null,
    2
  )}\n`
);
console.log(`attested ${passed.join(", ")} on ${report.gpu.vendor} ${report.gpu.architecture}; commit scripts/verify/attestation.json`);
