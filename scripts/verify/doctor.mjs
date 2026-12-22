#!/usr/bin/env node
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  FIRST_PORT,
  MODES,
  ROOT,
  buildState,
  findPort,
  headSha,
  liveServer,
  playwright,
  portFree,
  probeWebGPU,
  readServer,
  systemChrome,
  verifyWorktrees,
} from "./harness.mjs";

const results = [];
const ok = (name, detail) => results.push({ name, status: "ok", detail });
const warn = (name, detail) => results.push({ name, status: "warn", detail });
const fail = (name, detail) => results.push({ name, status: "FAIL", detail });

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

const [major, minor] = process.versions.node.split(".").map(Number);
if (major > 22 || (major === 22 && minor >= 18)) ok("node", `v${process.versions.node}`);
else fail("node", `v${process.versions.node} can't strip TypeScript, and checks import lib/*.ts (the app needs ${pkg.engines.node}). Fix: install Node 22.18 or newer.`);

const pinned = pkg.packageManager.replace(/^pnpm@/, "");
try {
  const pnpm = execSync("pnpm --version", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (pnpm === pinned) ok("pnpm", pnpm);
  else fail("pnpm", `${pnpm}, but package.json pins ${pinned}. Fix: corepack enable && corepack prepare pnpm@${pinned} --activate`);
} catch {
  fail("pnpm", `not on PATH. Fix: corepack enable && corepack prepare pnpm@${pinned} --activate`);
}

let chromium;
try {
  chromium = await playwright();
  ok("playwright-core", "resolvable");
} catch {
  fail("playwright-core", "not installed. Fix: pnpm install --frozen-lockfile");
}

const chrome = systemChrome();
if (chrome) ok("system chrome", chrome);
else warn("system chrome", "not found; local runs fall back to bundled chromium (no GPU layer). Fix: install Google Chrome.");
if (chromium) {
  const bundled = chromium.executablePath();
  if (fs.existsSync(bundled)) ok("bundled chromium", bundled);
  else warn("bundled chromium", `not installed (only needed with --browser bundled, as in CI). Fix: pnpm exec playwright-core install chromium`);
}

if (chrome && chromium) {
  try {
    const probe = await probeWebGPU({ kind: "system" });
    if (probe.adapter) ok("webgpu adapter", `requestAdapter() on http://localhost returned ${[probe.vendor, probe.architecture].filter(Boolean).join(" ") || "an adapter"}`);
    else warn("webgpu adapter", `${probe.reason}; the gpu layer will not run. Fix: update GPU drivers, or check chrome://gpu for "WebGPU: Hardware accelerated".`);
  } catch (error) {
    warn("webgpu adapter", `probe failed: ${error.message.split("\n")[0]}`);
  }
}

try {
  const port = await findPort();
  ok("ports", `${port} is the first free port from ${FIRST_PORT}${(await portFree(3000)) ? "" : "; 3000 is in use (the maintainer's dev server) and is never used"}`);
} catch (error) {
  fail("ports", error.message);
}

const state = buildState();
if (state.stale) warn("production build", `stale: ${state.reason}. launch.mjs --mode hosted and run.mjs rebuild it automatically.`);
else ok("production build", ".next/BUILD_ID is newer than every source file");

const head = headSha();
for (const mode of MODES) {
  const record = readServer(mode);
  if (!record) continue;
  const live = liveServer(mode);
  if (!live) {
    warn(`${mode} server`, `recorded pid ${record.pid} is gone. Fix: node scripts/verify/cleanup.mjs`);
    continue;
  }
  let status = "no answer";
  try {
    status = `HTTP ${(await fetch(`http://127.0.0.1:${live.port}/`, { signal: AbortSignal.timeout(10_000) })).status}`;
  } catch {}
  const detail = `pid ${live.pid} on port ${live.port} answers ${status}`;
  if (status !== "HTTP 200") fail(`${mode} server`, `${detail}. Fix: node scripts/verify/cleanup.mjs, then launch again.`);
  else if (live.sha !== head) warn(`${mode} server`, `${detail}, but it was launched at ${live.sha.slice(0, 7)} and HEAD is ${head.slice(0, 7)}. Fix: cleanup.mjs, then launch again.`);
  else ok(`${mode} server`, detail);
}

const worktrees = verifyWorktrees();
if (worktrees.length) fail("leftover worktrees", `${worktrees.join(", ")}. Fix: node scripts/verify/cleanup.mjs`);
else ok("leftover worktrees", "none");

try {
  const res = await fetch("https://huggingface.co/api/models?limit=1", { signal: AbortSignal.timeout(8_000) });
  if (res.ok) ok("hugging face hub", "reachable");
  else warn("hugging face hub", `HTTP ${res.status}; checks that load models or search the Hub will fail.`);
} catch (error) {
  warn("hugging face hub", `unreachable (${error.message}); checks that load models or search the Hub will fail.`);
}

console.log("| doctor | status | detail |\n|---|---|---|");
for (const r of results) console.log(`| ${r.name} | ${r.status} | ${r.detail} |`);
process.exit(results.some((r) => r.status === "FAIL") ? 1 : 0);
