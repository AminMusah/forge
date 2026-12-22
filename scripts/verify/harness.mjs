import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { register } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ROOT = path.resolve(import.meta.dirname, "../..");
/** The checkout whose harness is running. prove.mjs runs it inside an older commit's
 *  worktree and points this back here, so checks judge old app code by current contracts. */
export const HARNESS_ROOT = path.resolve(process.env.FORGE_VERIFY_HARNESS_ROOT ?? ROOT);
export const VERIFY_DIR = path.join(ROOT, ".verify");
export const RUN_DIR = path.join(VERIFY_DIR, "run");
export const RUNS_DIR = path.join(VERIFY_DIR, "runs");
export const PROFILE_DIR = path.resolve(process.env.FORGE_VERIFY_PROFILE ?? path.join(VERIFY_DIR, "chrome-profile"));
export const CHECKS_DIR = path.join(import.meta.dirname, "checks");
export const LEDGER_PATH = path.join(import.meta.dirname, "proofs.json");
export const SKILL_PATH = path.join(ROOT, ".claude", "skills", "verify-forge", "SKILL.md");
const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");

/** Two agents verifying on one machine each take a range; everything they launch inherits the variable. */
export const FIRST_PORT = Number(process.env.FORGE_VERIFY_FIRST_PORT ?? 3100);
const LAST_PORT = FIRST_PORT + 99;
export const MODES = ["hosted", "local"];
export const LAYERS = ["ci", "gpu", "catalog"];
/** Catalog checks run in Node against the Hub, with no server or browser. */
export const NODE_MODE = "node";
export const HOSTED_HOST = "forge.test";
/** A public address to the app (TEST-NET-3, never routed on the internet), and the cloud
 *  metadata address. The hosted server's connections to both land on loopback, so a check can
 *  play a public endpoint, and see a request that should never have been made. */
export const PUBLIC_ADDRESS = "203.0.113.10";
export const METADATA_ADDRESS = "169.254.169.254";
/** METADATA_ADDRESS carried inside an IPv6 address, spelled the way `new URL()` spells it. */
export const METADATA_IN_IPV6 = {
  "IPv4-mapped": "::ffff:a9fe:a9fe",
  "IPv4-compatible": "::a9fe:a9fe",
  NAT64: "64:ff9b::a9fe:a9fe",
  "local-use NAT64": "64:ff9b:1::a9fe:a9fe",
  "6to4": "2002:a9fe:a9fe::",
};

// A worktree nested inside this checkout makes Next infer the OUTER checkout as
// the workspace root (two lockfiles), so an old commit could build against this
// checkout's modules. Keeping them under the OS temp dir avoids any ancestor lockfile.
export const WORKTREE_ROOT = path.join(
  os.tmpdir(),
  "forge-verify",
  `${path.basename(ROOT)}-${createHash("sha256").update(ROOT).digest("hex").slice(0, 8)}`
);

export function verifyWorktrees() {
  const prefix = path.resolve(WORKTREE_ROOT).toLowerCase();
  return git(["worktree", "list", "--porcelain"])
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => path.resolve(line.slice("worktree ".length).trim()))
    .filter((dir) => dir.toLowerCase().startsWith(prefix));
}

/** What the harness itself imports. Loading any check loads them all, so a commit from before one of these needs it too. */
const HARNESS_PACKAGES = ["playwright-core", "convex", "convex-test"];

/** Links the packages a worktree's own install lacks from this checkout. */
export function linkHarnessPackages(dir) {
  for (const name of HARNESS_PACKAGES) {
    const link = path.join(dir, "node_modules", name);
    if (!fs.existsSync(link)) fs.symlinkSync(fs.realpathSync(path.join(ROOT, "node_modules", name)), link, "junction");
  }
}

export function removeWorktree(dir) {
  // The links point into this checkout's store; unlink them so removal never follows one.
  for (const name of HARNESS_PACKAGES) {
    const link = path.join(dir, "node_modules", name);
    if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
    try {
      fs.unlinkSync(link);
    } catch {
      fs.rmdirSync(link);
    }
  }
  try {
    git(["worktree", "remove", "--force", dir]);
  } catch {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function git(args, cwd = ROOT) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function headSha(cwd = ROOT) {
  return git(["rev-parse", "HEAD"], cwd);
}

// The harness writes the first two itself: proving two checks in a row left the first one's
// ledger entry uncommitted, and the second was recorded as proven on a changed tree. No check
// reads a Markdown file at the root.
const NOT_JUDGED = ["scripts/verify/proofs.json", "scripts/verify/attestation.json", "*.md"].map((glob) => `:(top,exclude,glob)${glob}`);

/** Uncommitted files, new ones included, that could change what a check sees. */
export function uncommittedFiles(cwd = ROOT) {
  return git(["status", "--porcelain", "--untracked-files=all", "--", ":(top)", ...NOT_JUDGED], cwd)
    .split("\n")
    .filter(Boolean)
    .map((line) => line.trim().replace(/^\S+\s+/, ""));
}

/** The commit a result vouches for, marked when the files were not exactly that commit's. */
export function headLabel(cwd = ROOT) {
  return `${headSha(cwd)}${uncommittedFiles(cwd).length ? "+dirty" : ""}`;
}

function lines(text) {
  return text.split("\n").map((l) => l.trim()).filter(Boolean);
}

export function tail(file, count = 30) {
  if (!fs.existsSync(file)) return "(no log)";
  return fs.readFileSync(file, "utf8").split("\n").slice(-count).join("\n");
}

export function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function portAnswers(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function portBindable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });
}

export async function portFree(port) {
  return !(await portAnswers(port)) && (await portBindable(port));
}

export async function findPort(from = FIRST_PORT) {
  for (let port = Math.max(from, FIRST_PORT); port <= LAST_PORT; port++) {
    if (await portFree(port)) return port;
  }
  throw new Error(`No free port in ${FIRST_PORT}-${LAST_PORT}. Run node scripts/verify/cleanup.mjs, or stop what holds them.`);
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

export function killTree(pid) {
  if (!isAlive(pid)) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch (error) {
      // It also fails when a child exited while it was walking the tree.
      if (isAlive(pid)) throw error;
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    process.kill(pid, "SIGKILL");
  }
}

const serverFile = (mode) => path.join(RUN_DIR, `server-${mode}.json`);
export const serverLog = (mode) => path.join(RUN_DIR, `server-${mode}.log`);

export function readServer(mode) {
  try {
    return JSON.parse(fs.readFileSync(serverFile(mode), "utf8"));
  } catch {
    return null;
  }
}

export function liveServer(mode) {
  const record = readServer(mode);
  return record && isAlive(record.pid) ? record : null;
}

export function stopServer(mode) {
  const record = readServer(mode);
  if (!record) return null;
  killTree(record.pid);
  fs.rmSync(serverFile(mode), { force: true });
  return record;
}

const NOT_IN_BUILD = /^(scripts\/verify\/|\.github\/|\.claude\/|docs\/|[^/]+\.md$|LICENSE$)/;

export function buildState(cwd = ROOT) {
  const buildId = path.join(cwd, ".next", "BUILD_ID");
  if (!fs.existsSync(buildId)) return { stale: true, reason: "there is no production build" };
  const builtAt = fs.statSync(buildId).mtimeMs;
  const files = lines(git(["ls-files", "--cached", "--others", "--exclude-standard"], cwd));
  const newer = files.find((file) => {
    if (NOT_IN_BUILD.test(file)) return false;
    try {
      return fs.statSync(path.join(cwd, file)).mtimeMs > builtAt;
    } catch {
      return false;
    }
  });
  return newer ? { stale: true, reason: `${newer} changed after the last build` } : { stale: false };
}

function runLogged(args, logPath) {
  const out = fs.openSync(logPath, "a");
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    stdio: ["ignore", out, out],
    windowsHide: true,
    env: serverEnv(),
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      fs.closeSync(out);
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(args[0])} ${args.slice(1).join(" ")} exited ${code}. Last lines of ${logPath}:\n${tail(logPath)}`));
    });
  });
}

export async function build(reason) {
  mkdirp(RUN_DIR);
  const logPath = path.join(RUN_DIR, "build.log");
  fs.writeFileSync(logPath, "");
  console.log(`building: ${reason} (log: ${path.relative(ROOT, logPath)})`);
  await runLogged([path.join(ROOT, "scripts", "vendor-deps.mjs")], logPath);
  await runLogged([NEXT_BIN, "build"], logPath);
}

function serverEnv() {
  // A developer's .env.local can name a real benchmark store, and no check may write to it. Next keeps a variable that is set, even to nothing.
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_CONVEX_URL: "", BENCHMARK_WRITE_SECRET: "" };
  delete env.NODE_ENV;
  return env;
}

async function waitForHttp(record, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = "no response";
  while (Date.now() < deadline) {
    if (!isAlive(record.pid)) {
      throw new Error(`The ${record.mode} server exited before it answered. Last lines of ${record.log}:\n${tail(record.log)}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${record.port}/`, { signal: AbortSignal.timeout(60_000) });
      if (res.status === 200) return;
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`The ${record.mode} server did not answer 200 on / within ${timeoutMs / 1000}s (${last}). Last lines of ${record.log}:\n${tail(record.log)}`);
}

export async function launchServer(mode, { port } = {}) {
  if (!MODES.includes(mode)) throw new Error(`Unknown mode "${mode}". Use one of: ${MODES.join(", ")}.`);
  const running = liveServer(mode);
  if (running) {
    throw new Error(`A ${mode} server from an earlier launch is still running (pid ${running.pid}, port ${running.port}). Reuse it, or run node scripts/verify/cleanup.mjs first.`);
  }
  mkdirp(RUN_DIR);
  if (mode === "hosted") {
    const state = buildState();
    if (state.stale) await build(state.reason);
  }
  if (port === undefined) port = await findPort();
  else if (port === 3000 || !(await portFree(port))) {
    throw new Error(`Port ${port} is taken${port === 3000 ? " (3000 belongs to the maintainer's own dev server)" : ""}. Omit --port to pick a free one from ${FIRST_PORT}.`);
  }
  const log = serverLog(mode);
  const out = fs.openSync(log, "w");
  const hosted = mode === "hosted";
  const preload = hosted ? ["--import", pathToFileURL(path.join(import.meta.dirname, "reroute.mjs")).href] : [];
  const child = spawn(process.execPath, [...preload, NEXT_BIN, hosted ? "start" : "dev", "-p", String(port)], {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
    env: { ...serverEnv(), ...(hosted && { FORGE_VERIFY_REROUTE: [PUBLIC_ADDRESS, METADATA_ADDRESS, ...Object.values(METADATA_IN_IPV6)].join() }) },
  });
  child.unref();
  fs.closeSync(out);
  const record = {
    mode,
    pid: child.pid,
    port,
    root: ROOT,
    sha: headSha(),
    log,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(serverFile(mode), JSON.stringify(record, null, 2));
  try {
    await waitForHttp(record, mode === "hosted" ? 60_000 : 240_000);
  } catch (error) {
    stopServer(mode);
    throw error;
  }
  return record;
}

/** The origin a check opens. Hosted pages load from a non-loopback name, like a real deploy. */
export function baseURLFor(record) {
  const host = record.mode === "hosted" ? HOSTED_HOST : "localhost";
  return `http://${host}:${record.port}`;
}

export function systemChrome() {
  const candidates = {
    win32: [
      path.join(process.env.PROGRAMFILES ?? "C:/Program Files", "Google/Chrome/Application/chrome.exe"),
      path.join(process.env["PROGRAMFILES(X86)"] ?? "C:/Program Files (x86)", "Google/Chrome/Application/chrome.exe"),
      path.join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
    ],
    darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
    linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"],
  }[process.platform] ?? [];
  return candidates.find((file) => file && fs.existsSync(file)) ?? null;
}

export function defaultBrowserKind() {
  return process.env.CI || !systemChrome() ? "bundled" : "system";
}

export function chromeArgs({ hostedPorts = [], gpu = false } = {}) {
  const args = [`--host-resolver-rules=MAP ${HOSTED_HOST} 127.0.0.1`];
  if (hostedPorts.length) {
    // A deploy is https, so the page is a secure context; plain http://forge.test is not.
    const origins = hostedPorts.map((port) => `http://${HOSTED_HOST}:${port}`).join(",");
    args.push(`--unsafely-treat-insecure-origin-as-secure=${origins}`);
  }
  if (gpu) {
    args.push(
      "--enable-unsafe-webgpu",
      // Dictation records a real capture stream fed from the speech fixture. A Web Audio
      // stand-in stops producing samples once a WebGPU model has run in the tab (measured).
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${path.join(import.meta.dirname, "fixtures", "speech.wav")}`
    );
  }
  return args;
}

let appImportsRegistered = false;

/** Imports a TypeScript module from the harness checkout (e.g. "lib/output-shape.ts"), resolving "@/" like tsconfig. */
export async function importApp(relativePath) {
  if (!process.features.typescript) {
    throw new Error(`Importing ${relativePath} needs Node with TypeScript type stripping (22.18 or newer); this is ${process.version}.`);
  }
  if (!appImportsRegistered) {
    register("./app-imports.mjs", import.meta.url, { data: { root: HARNESS_ROOT } });
    appImportsRegistered = true;
  }
  return import(pathToFileURL(path.join(HARNESS_ROOT, relativePath)).href);
}

export async function playwright() {
  const { chromium } = await import("playwright-core");
  return chromium;
}

export async function launchBrowser({ kind = defaultBrowserKind(), headed = false, hostedPorts, gpu = false, profileDir, baseURL } = {}) {
  const chromium = await playwright();
  const options = {
    headless: !headed,
    args: chromeArgs({ hostedPorts, gpu }),
  };
  if (kind === "system") {
    const executablePath = systemChrome();
    if (!executablePath) throw new Error("No system Chrome found. Install Chrome, or pass --browser bundled after `pnpm exec playwright-core install chromium`.");
    options.executablePath = executablePath;
  } else {
    // Playwright's default, the headless shell, ignores --unsafely-treat-insecure-origin-as-secure, so hosted pages had no Cache Storage.
    options.channel = "chromium";
  }
  if (profileDir) {
    mkdirp(profileDir);
    return chromium.launchPersistentContext(profileDir, { ...options, baseURL, viewport: { width: 1280, height: 800 } });
  }
  return chromium.launch(options);
}

/** Serves a blank page on http://localhost (a secure context, which WebGPU needs) for one probe. */
export async function withBlankPage(fn) {
  const server = http.createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>verify probe</title>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(`http://localhost:${server.address().port}/`);
  } finally {
    server.close();
  }
}

export async function probeWebGPU({ kind = defaultBrowserKind(), headed = false } = {}) {
  const browser = await launchBrowser({ kind, headed, gpu: true });
  try {
    const page = await browser.newPage();
    return await withBlankPage(async (url) => {
      await page.goto(url);
      return page.evaluate(async () => {
        if (!("gpu" in navigator)) return { adapter: false, reason: "navigator.gpu is missing" };
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) return { adapter: false, reason: "requestAdapter() returned null" };
        const info = adapter.info ?? {};
        return { adapter: true, vendor: info.vendor, architecture: info.architecture };
      });
    });
  } finally {
    await browser.close();
  }
}

const CHECK_FIELDS = ["id", "feature", "layer", "mode", "guards", "files", "asserts", "run"];
const SHA = /^[0-9a-f]{7,40}$/;

function validateCheck(mod, file) {
  const missing = CHECK_FIELDS.filter((key) => mod[key] === undefined);
  const problems = missing.length ? [`missing export(s): ${missing.join(", ")}`] : [];
  if (mod.id !== path.basename(file, ".mjs")) problems.push(`id "${mod.id}" must equal the file name`);
  if (!LAYERS.includes(mod.layer)) problems.push(`layer must be one of ${LAYERS.join(", ")}`);
  const modes = mod.layer === "catalog" ? [NODE_MODE] : [...MODES, "both"];
  if (!modes.includes(mod.mode)) problems.push(`mode must be one of ${modes.join(", ")} for the ${mod.layer} layer`);
  if (!Array.isArray(mod.guards) || !mod.guards.every((g) => SHA.test(g))) problems.push("guards must be an array of commit shas");
  if (!Array.isArray(mod.files) || mod.files.length === 0) problems.push("files must list the globs this check covers");
  if (typeof mod.run !== "function") problems.push("run must be a function");
  if (problems.length) throw new Error(`scripts/verify/checks/${file}: ${problems.join("; ")}`);
}

export async function loadChecks() {
  const files = fs.readdirSync(CHECKS_DIR).filter((f) => f.endsWith(".mjs")).sort();
  return Promise.all(
    files.map(async (file) => {
      const mod = await import(pathToFileURL(path.join(CHECKS_DIR, file)).href);
      validateCheck(mod, file);
      return {
        ...mod,
        gating: mod.gating ?? true,
        modes: mod.mode === "both" ? MODES : [mod.mode],
        file: `scripts/verify/checks/${file}`,
      };
    })
  );
}

export function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        source += "(?:.*/)?";
      } else {
        source += ".*";
      }
    } else if (c === "*") {
      source += "[^/]*";
    } else if (c === "?") {
      source += "[^/]";
    } else {
      source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

export function changedFiles(base) {
  const ref = base ?? (gitRefExists("origin/main") ? "origin/main" : "main");
  const mergeBase = git(["merge-base", "HEAD", ref]);
  return [
    ...new Set([
      ...lines(git(["diff", "--name-only", mergeBase])),
      ...lines(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ];
}

function gitRefExists(ref) {
  try {
    git(["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

/** A changed file selects a check when it matches the check's globs or is the check itself; a harness change selects all. */
export function checksForFiles(checks, changed) {
  const harnessChanged = changed.some((f) => f.startsWith("scripts/verify/") && !f.startsWith("scripts/verify/checks/") && f !== "scripts/verify/proofs.json");
  if (harnessChanged) return checks;
  return checks.filter((check) => {
    const patterns = check.files.map(globToRegExp);
    return changed.some((file) => file === check.file || patterns.some((re) => re.test(file)));
  });
}

export function normalizedSource(file) {
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

export function moduleHash(check) {
  return `sha256:${createHash("sha256").update(normalizedSource(path.join(ROOT, check.file))).digest("hex")}`;
}

export function readLedger() {
  try {
    return JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
  } catch {
    return {};
  }
}

export function writeLedger(ledger) {
  const sorted = Object.fromEntries(Object.entries(ledger).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(LEDGER_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
}

export function ledgerProblems(checks, ledger) {
  const problems = [];
  const ids = new Set(checks.map((c) => c.id));
  for (const check of checks) {
    if (check.guards.length === 0) continue;
    const entry = ledger[check.id];
    const fix = `re-run node scripts/verify/prove.mjs ${check.id}`;
    if (!entry) {
      problems.push(`${check.id}: no proof recorded; ${fix}`);
      continue;
    }
    if (entry.module !== moduleHash(check)) problems.push(`${check.id}: the check changed since it was proven; ${fix}`);
    for (const guard of check.guards) {
      const proof = entry.proofs?.find((p) => p.guard.startsWith(guard) || guard.startsWith(p.guard));
      if (!proof) problems.push(`${check.id}: no proof for guard ${guard}; ${fix}`);
      else if (!proof.redOnParent || !proof.greenOnHead) problems.push(`${check.id}: guard ${guard} was not red on its parent and green on HEAD; ${fix}`);
    }
  }
  for (const id of Object.keys(ledger)) {
    if (!ids.has(id)) problems.push(`${id}: in scripts/verify/proofs.json but no such check exists; remove the entry`);
  }
  return problems;
}

/** A local OpenAI-compatible endpoint with open CORS that streams `tokens` as SSE chunks. With `gate`, a promise, it sends only the first until that resolves. */
export async function fakeOpenAI({ tokens = 20, delayMs = 0, model = "fake-model", gate } = {}) {
  const pieces = typeof tokens === "number" ? Array.from({ length: tokens }, (_, i) => `t${i} `) : tokens;
  const requests = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const record = { method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null, aborted: false };
    requests.push(record);
    if (req.url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data: [{ id: model, object: "model" }] }));
    }
    if (!req.url.endsWith("/chat/completions")) return res.writeHead(404).end();
    const chunk = (delta, finish = null) => ({
      id: "chatcmpl-fake",
      object: "chat.completion.chunk",
      created: 0,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    if (!record.body?.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        id: "chatcmpl-fake",
        object: "chat.completion",
        created: 0,
        model,
        choices: [{ index: 0, message: { role: "assistant", content: pieces.join("") }, finish_reason: "stop" }],
      }));
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.once("close", () => {
      if (!res.writableFinished) record.aborted = true;
    });
    for (const piece of pieces) {
      if (record.aborted) return;
      res.write(`data: ${JSON.stringify(chunk({ content: piece }))}\n\n`);
      await gate;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    }
    res.write(`data: ${JSON.stringify(chunk({}, "stop"))}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
