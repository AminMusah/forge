#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  LAYERS,
  NODE_MODE,
  ROOT,
  RUNS_DIR,
  PROFILE_DIR,
  SKILL_PATH,
  baseURLFor,
  buildState,
  changedFiles,
  defaultBrowserKind,
  fakeOpenAI,
  headSha,
  launchBrowser,
  launchServer,
  liveServer,
  loadChecks,
  mkdirp,
  probeWebGPU,
  serverLog,
  stopServer,
  uncommittedFiles,
} from "./harness.mjs";
import { selectChecks, unmetRequest, withoutAdapter } from "./selection.mjs";

const USAGE = `Usage: node scripts/verify/run.mjs [check-id ...] [options]

Selection (default: every ci-layer check):
  --feature <name>     checks whose feature is <name>
  --changed            checks whose files match \`git diff --name-only\` against the merge base with origin/main
  --base <ref>         compare --changed against <ref> instead
  --layer <name>       checks of one layer: ci, gpu or catalog (pnpm verify:catalog is --layer catalog)
  --gpu                include the gpu layer (system Chrome with --enable-unsafe-webgpu, warm profile).
                       Naming a gpu check or passing --layer gpu implies it
  --hub                only checks that download from the Hugging Face Hub (hub: true). Without it they
                       run only when named, selected by --layer or selected by --changed, so a Hub
                       outage can't fail unrelated work. The catalog layer is all Hub checks run in Node

Exit 1 when a gating check fails, when a check you named did not run, when --gpu found no adapter,
or when every selected check was skipped. --changed exits 0 when no check covers what you changed.

Browser:
  --browser system|bundled   system Chrome locally; bundled chromium when CI is set
  --headed                   show the window

Output:
  --json <file>        also write the report to <file>
  --keep               leave servers this run launched running (cleanup.mjs stops them)

Feature map:
  --map                print the feature map generated from the check modules
  --map --write        write it into .claude/skills/verify-forge/SKILL.md
  --map --check        exit 1 when SKILL.md's map is stale`;

const { values: opts, positionals: ids } = parseArgs({
  allowPositionals: true,
  options: {
    feature: { type: "string" },
    layer: { type: "string" },
    changed: { type: "boolean" },
    base: { type: "string" },
    gpu: { type: "boolean" },
    hub: { type: "boolean" },
    browser: { type: "string" },
    headed: { type: "boolean" },
    json: { type: "string" },
    keep: { type: "boolean" },
    map: { type: "boolean" },
    write: { type: "boolean" },
    check: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}

const checks = await loadChecks();

if (opts.map) process.exit(featureMap(checks));

const kind = opts.browser ?? defaultBrowserKind();
let selection = selectChecks(checks, selectionRequest());
let gpu = null;
if (selection.runnable.some((c) => c.layer === "gpu")) {
  gpu = await probeWebGPU({ kind: "system", headed: opts.headed });
  if (!gpu.adapter) selection = withoutAdapter(selection);
}
const { runnable } = selection;
const unmet = unmetRequest(selection);
const notRun = layersNotRun(selection);
const selected = [...runnable, ...selection.skipped.map((s) => s.check)];
const unselected = checks.filter((c) => !selected.includes(c));

const runDir = mkdirp(path.join(RUNS_DIR, new Date().toISOString().replace(/[:.]/g, "-")));
const report = {
  sha: headSha(),
  dirty: uncommittedFiles().length > 0,
  startedAt: new Date().toISOString(),
  browser: kind,
  gpu,
  servers: [],
  checks: [],
  notRun,
  unselected: unselected.map((c) => c.id),
  unmet,
};

const servers = {};
const launchedHere = [];
let browser;
let hostedPorts = [];
try {
  for (const mode of new Set(runnable.flatMap((c) => c.modes).filter((m) => m !== NODE_MODE))) {
    let record = liveServer(mode);
    if (record && mode === "hosted" && buildState().stale) {
      console.log(`relaunching the hosted server: ${buildState().reason}`);
      stopServer(mode);
      record = null;
    }
    if (!record) {
      console.log(`launching the ${mode} server...`);
      record = await launchServer(mode);
      launchedHere.push(mode);
    }
    servers[mode] = record;
    report.servers.push({ mode, port: record.port, pid: record.pid, sha: record.sha, launchedByThisRun: launchedHere.includes(mode) });
  }

  hostedPorts = servers.hosted ? [servers.hosted.port] : [];
  if (runnable.some((c) => c.layer === "ci")) {
    browser = await launchBrowser({ kind, headed: opts.headed, hostedPorts });
    report.browserVersion = browser.version();
  }

  for (const check of runnable) {
    for (const mode of check.modes) {
      let result = await runCheck(check, mode);
      // Retried only on errors: a failed assertion is a finding, a dropped Hub connection is not.
      for (let attempt = 2; result.status === "error" && attempt <= 1 + (check.retries ?? 0); attempt++) {
        console.log(`ERROR ${check.id} [${mode}] (${result.error?.split("\n")[0]}); attempt ${attempt}`);
        result = { ...(await runCheck(check, mode)), attempts: attempt };
      }
      report.checks.push(result);
      console.log(`${result.status.toUpperCase().padEnd(5)} ${check.id} [${mode}] ${result.ms}ms${result.error ? `\n      ${result.error.split("\n").join("\n      ")}` : ""}`);
    }
  }
} catch (error) {
  report.harnessError = error.message;
  console.error(`harness error: ${error.message}`);
} finally {
  await browser?.close();
  for (const mode of Object.keys(servers)) {
    if (fs.existsSync(serverLog(mode))) fs.copyFileSync(serverLog(mode), path.join(runDir, `server-${mode}.log`));
  }
  if (!opts.keep) for (const mode of launchedHere) stopServer(mode);
}

report.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(runDir, "report.json"), JSON.stringify(report, null, 2));
if (opts.json) fs.writeFileSync(path.resolve(opts.json), JSON.stringify(report, null, 2));
printSummary(report, runDir);

const gatingFailure = report.checks.some((r) => r.status !== "pass" && r.gating);
process.exit(report.harnessError || gatingFailure || unmet.length ? 1 : 0);

function selectionRequest() {
  const unknown = ids.filter((id) => !checks.some((c) => c.id === id));
  if (unknown.length) {
    console.error(`Unknown check(s): ${unknown.join(", ")}. Known: ${checks.map((c) => c.id).join(", ")}`);
    process.exit(2);
  }
  if (opts.layer && !LAYERS.includes(opts.layer)) {
    console.error(`Unknown layer ${opts.layer}. Known: ${LAYERS.join(", ")}`);
    process.exit(2);
  }
  const changed = opts.changed ? changedFiles(opts.base) : undefined;
  if (changed) console.log(`--changed: ${changed.length} changed file(s)`);
  return { ids, feature: opts.feature, layer: opts.layer, hub: opts.hub, gpu: opts.gpu, changed };
}

function layersNotRun({ runnable, skipped }) {
  const names = (test) => skipped.filter(test).map((s) => s.check.id).join(", ");
  const rows = [{ layer: "static", reason: "run.mjs does not run it; run `pnpm check` (typecheck, lint, lint:proofs, build)" }];
  if (!runnable.some((c) => c.layer === "catalog")) {
    const ids = names((s) => s.check.layer === "catalog");
    rows.push({ layer: "catalog", reason: ids ? `${ids} read the Hub; run \`pnpm verify:catalog\` or use --changed` : "not selected" });
  }
  const hub = names((s) => s.why === "hub" && s.check.layer !== "catalog");
  if (hub) rows.push({ layer: "hub", reason: `${hub} download from the Hub; name them or use --changed` });
  if (!runnable.some((c) => c.layer === "gpu")) {
    const ids = names((s) => s.check.layer === "gpu");
    const reason = gpu && !gpu.adapter ? `no WebGPU adapter (${gpu.reason}); run node scripts/verify/doctor.mjs` : ids ? `not requested; pass --gpu to run ${ids}` : "not selected";
    rows.push({ layer: "gpu", reason });
  }
  return rows;
}

async function runCheck(check, mode) {
  if (check.layer === "catalog") return runNodeCheck(check);
  const started = Date.now();
  const server = servers[mode];
  const baseURL = baseURLFor(server);
  const context =
    check.layer === "gpu"
      ? await launchBrowser({ kind: "system", headed: opts.headed, hostedPorts, gpu: true, profileDir: PROFILE_DIR, baseURL })
      : await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const consoleEntries = [];
  const notes = {};
  const screenshots = [];
  const cleanups = [];
  const label = `${check.id}.${mode}`;
  const onConsole = (msg) => consoleEntries.push({ type: msg.type(), text: msg.text(), url: msg.location()?.url ?? "" });
  const onError = (error) => consoleEntries.push({ type: "pageerror", text: String(error.error?.() ?? error), url: "" });
  context.on("console", onConsole);
  context.on("weberror", onError);
  // Vercel's edge serves these on a deploy; under `next start` they 404 and pollute the console.
  await context.route(/\/_vercel\/insights\/|va\.vercel-scripts\.com/, (route) =>
    route.fulfill({ status: 200, contentType: "text/javascript", body: "" })
  );
  const page = await context.newPage();
  const ctx = {
    page,
    context,
    mode,
    baseURL,
    console: consoleEntries,
    evidence: {
      async screenshot(name, target = page) {
        const file = `${label}.${name}.png`;
        await target.screenshot({ path: path.join(runDir, file), fullPage: true });
        screenshots.push(file);
        return file;
      },
      note(key, value) {
        notes[key] = value;
      },
    },
    stub(pattern, handler) {
      return context.route(pattern, typeof handler === "function" ? handler : (route) => route.fulfill(handler));
    },
    async fakeOpenAI(options) {
      const fake = await fakeOpenAI(options);
      cleanups.push(fake.close);
      return fake;
    },
  };
  let result;
  try {
    result = await outcome(check, ctx);
    if (result.status !== "pass") await ctx.evidence.screenshot("failure").catch(() => {});
  } finally {
    for (const close of cleanups) await close();
    await context.close();
  }
  return { id: check.id, mode, ...result, gating: check.gating, ms: Date.now() - started, notes, screenshots, console: consoleEntries };
}

async function runNodeCheck(check) {
  const started = Date.now();
  const notes = {};
  const ctx = {
    mode: NODE_MODE,
    evidence: {
      note(key, value) {
        notes[key] = value;
      },
    },
  };
  const result = await outcome(check, ctx);
  return { id: check.id, mode: NODE_MODE, ...result, gating: check.gating, ms: Date.now() - started, notes, screenshots: [], console: [] };
}

async function outcome(check, ctx) {
  try {
    await withTimeout(check.run(ctx), check.timeoutMs ?? 120_000, `${check.id} timed out`);
    return { status: "pass" };
  } catch (caught) {
    return { status: caught?.name === "AssertionError" ? "fail" : "error", error: caught?.message ?? String(caught) };
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function printSummary(rep, dir) {
  const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 120);
  const rows = rep.checks.map((r) => {
    const result = r.status === "pass" ? "PASS" : `${r.status.toUpperCase()}${r.gating ? "" : " (non-gating)"}`;
    return `| ${r.id} | ${r.mode} | ${result} | ${r.ms} | ${cell(r.error)} |`;
  });
  console.log(`\n| check | mode | result | ms | detail |\n|---|---|---|---|---|\n${rows.join("\n") || "| (none) | | | | |"}`);
  console.log(`\ncommit ${rep.sha.slice(0, 7)}${rep.dirty ? " + uncommitted changes" : ""}, browser ${rep.browser}${rep.browserVersion ? ` ${rep.browserVersion}` : ""}`);
  for (const n of rep.notRun) console.log(`not run: layer ${n.layer}: ${n.reason}`);
  if (rep.unselected.length) console.log(`not selected: ${rep.unselected.join(", ")}`);
  if (rep.harnessError) console.log(`HARNESS ERROR: ${rep.harnessError}`);
  for (const line of rep.unmet) console.log(`NOT VERIFIED: ${line}`);
  if (!rep.checks.length && !rep.unmet.length && !rep.harnessError) console.log("Nothing ran, and nothing needed to: no check covers the files you changed.");
  console.log(`evidence: ${path.relative(ROOT, dir)}${path.sep}report.json`);
}

function featureMap(all) {
  const START = "<!-- feature-map:start -->";
  const END = "<!-- feature-map:end -->";
  const byFeature = Map.groupBy(all, (c) => c.feature);
  const rows = [...byFeature.keys()].sort().flatMap((feature) =>
    byFeature.get(feature).map((c) => {
      const guards = c.guards.length ? c.guards.map((g) => g.slice(0, 7)).join(", ") : "none";
      const gating = c.gating ? "" : " (non-gating)";
      return `| ${feature} | \`${c.id}\`${gating} | ${c.layer}${c.hub ? " + hub" : ""} / ${c.mode} | ${c.asserts} | ${guards} | ${c.files.map((f) => `\`${f}\``).join(", ")} |`;
    })
  );
  const map = [
    START,
    "<!-- Generated by `node scripts/verify/run.mjs --map --write` from scripts/verify/checks/*.mjs. Do not edit by hand. -->",
    "",
    "| Feature | Check | Layer / mode | Asserts | Guards | Files it covers |",
    "|---|---|---|---|---|---|",
    ...rows,
    "",
    `Run one feature with \`node scripts/verify/run.mjs --feature <feature>\`. Features: ${[...byFeature.keys()].sort().map((f) => `\`${f}\``).join(", ")}.`,
    END,
  ].join("\n");

  if (!opts.write && !opts.check) {
    console.log(map);
    return 0;
  }
  const skill = fs.existsSync(SKILL_PATH) ? fs.readFileSync(SKILL_PATH, "utf8").replace(/\r\n/g, "\n") : "";
  const start = skill.indexOf(START);
  const end = skill.indexOf(END);
  if (start === -1 || end === -1) {
    console.error(`${path.relative(ROOT, SKILL_PATH)} has no ${START} ... ${END} block.`);
    return 1;
  }
  const next = skill.slice(0, start) + map + skill.slice(end + END.length);
  if (opts.check) {
    if (next === skill) return 0;
    console.error(`The feature map in ${path.relative(ROOT, SKILL_PATH)} is stale. Run: node scripts/verify/run.mjs --map --write`);
    return 1;
  }
  fs.writeFileSync(SKILL_PATH, next);
  console.log(`wrote the feature map into ${path.relative(ROOT, SKILL_PATH)}`);
  return 0;
}
