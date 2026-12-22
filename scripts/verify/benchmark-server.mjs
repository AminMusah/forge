import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { convexToJson } from "convex/values";

import { HARNESS_ROOT, HOSTED_HOST, ROOT, build, buildState, findPort, importApp, killTree } from "./harness.mjs";

export const SECRET = "verify-only-secret-verify-only-secret";

/** The app's own Convex functions and schema, run in memory by convex-test. */
export async function convexInMemory() {
  process.env.BENCHMARK_WRITE_SECRET = SECRET;
  const modules = Object.fromEntries(
    fs
      .readdirSync(path.join(HARNESS_ROOT, "convex"), { recursive: true })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => file.endsWith(".ts"))
      .map((file) => [`./${file}`, () => importApp(`convex/${file}`)])
  );
  const { default: schema } = await importApp("convex/schema.ts");
  return { t: convexTest(schema, modules), modules };
}

const bodyOf = async (req) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
};

/**
 * Convex's HTTP API and the Hub's, on one local server that keeps every request
 * it gets. `hub(modelId)` returns the status and body the Hub answers with.
 */
export async function standIns({ hub }) {
  const { t } = await convexInMemory();
  const seen = { hub: [], convex: [] };
  const outage = { convex: false };
  const server = http.createServer(async (req, res) => {
    const request = { url: req.url, headers: req.headers, body: await bodyOf(req) };
    const answer = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url.startsWith("/api/models/")) {
      seen.hub.push(request);
      const { status, body } = hub(decodeURIComponent(new URL(req.url, "http://hub").pathname.slice("/api/models/".length)));
      return answer(status, body);
    }
    seen.convex.push(request);
    // What Convex says when a call's arguments don't fit: it quotes them.
    if (outage.convex) return answer(560, { status: "error", errorMessage: `ArgumentValidationError. Object: ${request.body}` });
    const { path, args } = JSON.parse(request.body);
    try {
      answer(200, { status: "success", value: await t.mutation(makeFunctionReference(path), args[0]), logLines: [] });
    } catch (error) {
      answer(560, { status: "error", errorMessage: String(error), errorData: error.data });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stored = () => t.run(async (ctx) => ({ runs: await ctx.db.query("runs").collect(), summaries: await ctx.db.query("summaries").collect() }));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, outage, stored, close: () => server.close() };
}

/** Convex's timestamps travel as base64 of 8 little-endian bytes. */
const timestamp = (n) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(n));
  return bytes.toString("base64");
};

/**
 * A Convex deployment for the pages of `context` that subscribe to `url`. It
 * speaks the client's sync protocol and answers with the app's own functions,
 * run in memory. `write` stores records as /api/runs does and updates every open
 * page. `state.failing` makes queries throw, and `down()` drops the connection
 * and refuses new ones until `up()`.
 */
export async function liveStore(context, url) {
  const { t } = await convexInMemory();
  const state = { failing: false, connections: 0, asked: [] };
  const open = new Set();
  let refusing = false;

  await context.routeWebSocket(new RegExp(`^${url.replace("https:", "wss:").replaceAll(".", "\\.")}/api/[^/]+/sync$`), (socket) => {
    if (refusing) return void socket.close({ code: 1001 });
    state.connections++;
    const queries = new Map();
    let version = { querySet: 0, identity: 0, ts: timestamp(0) };
    let clock = 0;
    const connection = { socket, send: Promise.resolve() };
    const answer = async (querySet, ids) => {
      const modifications = await Promise.all(
        ids.map(async (queryId) => {
          const { path, args } = queries.get(queryId);
          const common = { queryId, logLines: [], journal: null };
          try {
            if (state.failing) throw new Error("the store is failing");
            return { type: "QueryUpdated", ...common, value: convexToJson(await t.query(makeFunctionReference(path), args)) };
          } catch (error) {
            return { type: "QueryFailed", ...common, errorMessage: String(error), errorData: null };
          }
        })
      );
      const endVersion = { ...version, querySet, ts: timestamp(++clock) };
      socket.send(JSON.stringify({ type: "Transition", startVersion: version, endVersion, modifications }));
      version = endVersion;
    };
    // One at a time: each transition starts at the version the last one ended at.
    const queue = (work) => (connection.send = connection.send.then(work));
    connection.refresh = () => queue(() => answer(version.querySet, [...queries.keys()]));
    socket.onMessage((message) => {
      const { type, newVersion, modifications } = JSON.parse(message);
      if (type !== "ModifyQuerySet") return;
      queue(() => {
        const added = [];
        for (const change of modifications) {
          if (change.type === "Remove") queries.delete(change.queryId);
          else {
            queries.set(change.queryId, { path: change.udfPath, args: change.args[0] });
            state.asked.push({ path: change.udfPath, args: change.args[0] });
            added.push(change.queryId);
          }
        }
        return answer(newVersion, added);
      });
    });
    socket.onClose(() => open.delete(connection));
    open.add(connection);
  });

  const refresh = () => Promise.all([...open].map((connection) => connection.refresh()));
  return {
    state,
    open: () => open.size,
    refresh,
    async write(records) {
      for (const record of records) await t.mutation(makeFunctionReference("runs:add"), { secret: SECRET, record });
      await refresh();
    },
    down() {
      refusing = true;
      for (const { socket } of open) socket.close({ code: 1001 });
      open.clear();
    },
    up: () => (refusing = false),
  };
}

/** The checkout's production build on its own port, with this environment and its Hub requests sent to `hubURL`. */
export async function startBuild({ env, hubURL }) {
  const { stale, reason } = buildState();
  if (stale) await build(reason);
  const port = await findPort();
  let log = "";
  const preload = pathToFileURL(path.join(import.meta.dirname, "reroute-hub.mjs")).href;
  const child = spawn(process.execPath, ["--import", preload, path.join(ROOT, "node_modules/next/dist/bin/next"), "start", "-p", String(port)], {
    cwd: ROOT,
    detached: process.platform !== "win32",
    windowsHide: true,
    env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", FORGE_VERIFY_HUB: hubURL, ...env },
  });
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const stop = () => killTree(child.pid);
  for (const deadline = Date.now() + 60_000; ; ) {
    const up = await fetch(`http://127.0.0.1:${port}/`).then((res) => res.ok, () => false);
    if (up) break;
    if (child.exitCode !== null || Date.now() > deadline) {
      stop();
      throw new Error(`next start didn't answer on port ${port}:\n${log}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return { baseURL: `http://${HOSTED_HOST}:${port}`, log: () => log, stop };
}

/** Marks pages as coming from a server with a store. The harness's own servers have none; benchmark.asks-only-with-a-store covers one that does. */
export async function pretendStore(context) {
  const { RUN_STORE_ATTRIBUTE } = await importApp("lib/deployment/page-policy.ts");
  await context.addInitScript((attribute) => {
    if (window.top !== window) return;
    const mark = () => document.documentElement?.setAttribute(attribute, "");
    mark();
    new MutationObserver((_, observer) => {
      mark();
      observer.disconnect();
    }).observe(document, { childList: true });
  }, RUN_STORE_ATTRIBUTE);
}

/** An init script: a page whose clock skipMinute() can move. A tab sends only so many records of real use a minute. */
export const movableClock = () => {
  const now = performance.now.bind(performance);
  window.__skipped = 0;
  performance.now = () => now() + window.__skipped;
};
export const skipMinute = (page) => page.evaluate(() => void (window.__skipped += 60_000));
