#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  PROFILE_DIR,
  ROOT,
  WORKTREE_ROOT,
  git,
  headLabel,
  ledgerProblems,
  loadChecks,
  mkdirp,
  moduleHash,
  readLedger,
  removeWorktree,
  uncommittedFiles,
  writeLedger,
} from "./harness.mjs";

const USAGE = `Usage:
  node scripts/verify/prove.mjs <check-id> [--sha <sha> ...] [--keep]
      For each guard sha (or each --sha): run the check on <sha>^ and expect it to FAIL,
      then run it on this checkout and expect it to PASS. Records the result in
      scripts/verify/proofs.json, which is committed.
  node scripts/verify/prove.mjs --check
      Exit 1 when proofs.json is stale: a guarded check has no proof, or its module changed since.`;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sha: { type: "string", multiple: true },
    keep: { type: "boolean" },
    check: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (opts.help || (!opts.check && positionals.length !== 1)) {
  console.log(USAGE);
  process.exit(opts.help ? 0 : 2);
}

const checks = await loadChecks();

if (opts.check) {
  const problems = ledgerProblems(checks, readLedger());
  for (const problem of problems) console.error(problem);
  if (!problems.length) console.log(`proofs.json is current for ${checks.filter((c) => c.guards.length).length} guarded check(s)`);
  process.exit(problems.length ? 1 : 0);
}

const check = checks.find((c) => c.id === positionals[0]);
if (!check) {
  console.error(`Unknown check ${positionals[0]}. Known: ${checks.map((c) => c.id).join(", ")}`);
  process.exit(2);
}
const shas = (opts.sha ?? check.guards).map((sha) => git(["rev-parse", sha]));
if (!shas.length) {
  console.error(`${check.id} guards no commit. Add the sha it guards to its \`guards\` export, or pass --sha.`);
  process.exit(2);
}
const uncommitted = uncommittedFiles();
if (uncommitted.length) console.warn(`warning: the green run uses uncommitted changes, so the proof will say +dirty: ${uncommitted.join(", ")}`);

const playwrightDir = path.dirname(fs.realpathSync(createRequire(path.join(ROOT, "package.json")).resolve("playwright-core/package.json")));

function runCheckIn(cwd, label) {
  const json = path.join(mkdirp(path.join(ROOT, ".verify", "prove")), `${check.id}.${label}.json`);
  fs.rmSync(json, { force: true });
  const args = [path.join(cwd, "scripts/verify/run.mjs"), check.id, "--json", json, ...(check.layer === "gpu" ? ["--gpu"] : [])];
  const result = spawnSync(process.execPath, args, {
    cwd,
    stdio: "inherit",
    // The worktree judges its old app by this checkout's contracts, and reuses this
    // checkout's Chrome profile so model weights are already cached.
    env: { ...process.env, FORGE_VERIFY_HARNESS_ROOT: ROOT, FORGE_VERIFY_PROFILE: PROFILE_DIR },
  });
  if (!fs.existsSync(json)) throw new Error(`run.mjs in ${cwd} wrote no report (exit ${result.status})`);
  const report = JSON.parse(fs.readFileSync(json, "utf8"));
  if (report.harnessError) throw new Error(`harness error in ${cwd}: ${report.harnessError}`);
  return report.checks;
}

function prepareWorktree(sha) {
  const dir = path.join(WORKTREE_ROOT, sha.slice(0, 12));
  if (fs.existsSync(dir)) removeWorktree(dir);
  git(["worktree", "prune"]);
  mkdirp(WORKTREE_ROOT);
  git(["worktree", "add", "--detach", dir, `${sha}^`]);
  fs.cpSync(path.join(ROOT, "scripts", "verify"), path.join(dir, "scripts", "verify"), { recursive: true });
  console.log(`installing ${sha.slice(0, 7)}^ in ${dir}`);
  const install = spawnSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], {
    cwd: dir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (install.status !== 0) throw new Error(`pnpm install failed in ${dir}`);
  const link = path.join(dir, "node_modules", "playwright-core");
  if (!fs.existsSync(link)) fs.symlinkSync(playwrightDir, link, "junction");
  return dir;
}

const failures = [];
const proofs = [];
for (const sha of shas) {
  const parent = git(["rev-parse", `${sha}^`]);
  console.log(`\n== ${check.id}: expecting RED on ${sha.slice(0, 7)}^ (${parent.slice(0, 7)}) ==`);
  let dir;
  try {
    dir = prepareWorktree(sha);
    const results = runCheckIn(dir, `red-${sha.slice(0, 7)}`);
    const red = results.length > 0 && results.every((r) => r.status === "fail");
    if (!red) failures.push(`${sha.slice(0, 7)}^: expected every run to FAIL, got ${results.map((r) => `${r.mode}=${r.status}`).join(", ") || "no runs"}`);
    proofs.push({ guard: sha, parent, redOnParent: red, failure: results.map((r) => r.error?.split("\n")[0]).find(Boolean) ?? null });
  } catch (error) {
    failures.push(`${sha.slice(0, 7)}^: ${error.message}`);
    proofs.push({ guard: sha, parent, redOnParent: false, failure: null });
  } finally {
    if (dir && !opts.keep) removeWorktree(dir);
  }
}

console.log(`\n== ${check.id}: expecting GREEN on HEAD ==`);
const head = headLabel();
const headResults = runCheckIn(ROOT, "green-head");
const headNow = headLabel();
const green = headNow === head && headResults.length > 0 && headResults.every((r) => r.status === "pass");
if (headNow !== head) failures.push(`HEAD: the checkout changed during the green run (${head} to ${headNow}); run prove again`);
else if (!green) failures.push(`HEAD: expected every run to PASS, got ${headResults.map((r) => `${r.mode}=${r.status}`).join(", ")}`);

const at = new Date().toISOString().slice(0, 10);
const ledger = readLedger();
const previous = ledger[check.id]?.module === moduleHash(check) ? ledger[check.id].proofs : [];
ledger[check.id] = {
  module: moduleHash(check),
  proofs: [
    ...previous.filter((p) => !shas.includes(p.guard)),
    ...proofs.map((p) => ({ ...p, greenOnHead: green, head, at })),
  ].sort((a, b) => a.guard.localeCompare(b.guard)),
};
writeLedger(ledger);

console.log("");
for (const p of proofs) {
  console.log(`prove ${check.id}: ${p.redOnParent ? "red" : "NOT red"} on ${p.guard.slice(0, 7)}^ (${p.parent.slice(0, 7)})${p.failure ? ` [${p.failure}]` : ""}, ${green ? "green" : "NOT green"} on HEAD ${head.slice(0, 7)}${head.endsWith("+dirty") ? "+dirty" : ""}`);
}
for (const failure of failures) console.error(`FAILED ${failure}`);
process.exit(failures.length ? 1 : 0);
