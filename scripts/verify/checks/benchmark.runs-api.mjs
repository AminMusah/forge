import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { SECRET, standIns, startBuild } from "../benchmark-server.mjs";
import { importApp } from "../harness.mjs";
import { chatRun, playgroundRun } from "../run-record.mjs";

export const id = "benchmark.runs-api";
export const feature = "benchmark";
export const layer = "ci";
export const mode = "hosted";
export const guards = [];
export const files = [
  "app/api/runs/**",
  "convex/**",
  "convex.json",
  "lib/api/**",
  "lib/benchmark/**",
  "lib/deployment/**",
  "lib/browser-models/run-record.ts",
  "lib/forge-error.ts",
  "lib/models.ts",
  "lib/tasks.ts",
  "scripts/verify/benchmark-server.mjs",
  "scripts/verify/reroute-hub.mjs",
  "scripts/verify/run-record.mjs",
  "package.json",
];
export const asserts =
  "/api/runs stores a real record in Convex and refuses extra keys, text, impossible numbers, an oversized body and a model that is private, does another task or can't be checked; the sender's address, browser and cookies reach neither Convex, the Hub nor the log; without a Convex deployment it answers not-configured and asks nobody";

const MARKER = "zebra-quartz-7f3a";
const ADDRESS = "203.0.113.77";
/** A cloud's metadata service, in the shape of a Hub id. */
const METADATA = "169.254.169.254/latest";

export async function run({ context, evidence }) {
  const { ForgeError } = await importApp("lib/forge-error.ts");
  // Next keeps the Hub's answers on disk between runs of this check, so each run asks about its own models.
  const owner = `verify-${randomUUID().slice(0, 8)}`;
  const repo = (name) => `${owner}/${name}`;
  const listed = (id, pipeline_tag) => ({ status: 200, body: { _id: "0", id, private: false, pipeline_tag } });
  const hub = (modelId) => {
    if (modelId === repo("public") || modelId === repo("OLD-NAME")) return listed(repo("public"), "text-generation");
    if (modelId === repo("translator")) return listed(modelId, "translation");
    if (modelId === "Xenova/modnet") return listed(modelId, "image-segmentation");
    if (modelId === repo("unchecked")) return { status: 429, body: { error: "rate limited" } };
    return { status: 401, body: { error: "Invalid username or password." } };
  };

  const backend = await standIns({ hub });
  const servers = [];
  const open = async (env) => {
    const server = await startBuild({ env, hubURL: backend.url });
    servers.push(server);
    await context.addCookies([{ name: "hf_token", value: `${MARKER}-cookie`, url: server.baseURL }]);
    const page = await context.newPage();
    await page.addInitScript((ua) => Object.defineProperty(navigator, "userAgent", { value: ua }), `${MARKER}-ua`);
    await page.setExtraHTTPHeaders({ "user-agent": `${MARKER}-ua`, "x-forwarded-for": ADDRESS, "x-real-ip": ADDRESS, "x-marker": MARKER });
    await page.goto(server.baseURL);
    const send = async (record) => {
      const body = typeof record === "string" ? record : JSON.stringify(record);
      const { status, text } = await page.evaluate(async (body) => {
        const res = await fetch("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body });
        return { status: res.status, text: await res.text() };
      }, body);
      const json = JSON.parse(text);
      return { status, json, code: status === 200 ? null : ForgeError.fromWire(json, status).code };
    };
    return { server, send };
  };

  try {
    const { server, send } = await open({ NEXT_PUBLIC_CONVEX_URL: backend.url, BENCHMARK_WRITE_SECRET: SECRET });
    const good = chatRun({ modelId: repo("public") });

    const first = await send(good);
    assert.deepEqual([first.status, first.json], [200, { result: "stored" }]);
    const { runs, summaries } = await backend.stored();
    assert.deepEqual(runs.map((run) => run.record), [good], "Convex holds something other than the record that was sent");
    assert.deepEqual(summaries.map(({ modelId, runs }) => [modelId, runs]), [[good.modelId, 1]]);
    assert.deepEqual((await send(good)).json, first.json, "the answer to a second record tells what was stored before");
    assert.equal(backend.seen.hub.length, 1, "the Hub is asked again about a model it just described");
    evidence.note("Hub request", backend.seen.hub[0]);
    evidence.note("Convex request headers", backend.seen.convex[0].headers);

    const refused = {
      "an extra key": [{ ...good, ip: ADDRESS }, "invalid-request"],
      "text in a field": [chatRun({ modelId: repo("public"), gpu: { vendor: "Intel(R) Iris(R) Xe", architecture: null } }), "invalid-request"],
      "an oversized body": [JSON.stringify(good) + " ".repeat(5000), "invalid-request"],
      "not JSON": ["{", "invalid-request"],
      "an impossible speed": [chatRun({ modelId: repo("public"), work: { decodeTokensPerSecond: 9_999 } }), "run-refused"],
      "a private model": [chatRun({ modelId: repo("private") }), "run-refused"],
      "an address for a model": [chatRun({ modelId: METADATA }), "run-refused"],
      "another task's model": [chatRun({ modelId: repo("translator") }), "run-refused"],
      "a model the Hub won't describe now": [chatRun({ modelId: repo("unchecked") }), "hf-unreachable"],
    };
    for (const [name, [record, code]] of Object.entries(refused)) {
      const answer = await send(record);
      evidence.note(name, `${answer.status} ${JSON.stringify(answer.json)}`);
      assert.equal(answer.code, code, name);
    }
    assert.equal((await backend.stored()).runs.length, 2, "a refused record was stored");
    assert.ok(backend.seen.hub.some(({ url }) => decodeURIComponent(url).startsWith(`/api/models/${METADATA}`)), "a model named like an address was looked up anywhere but on the Hub");

    assert.equal((await send(chatRun({ modelId: repo("OLD-NAME") }))).status, 200);
    assert.equal((await send(playgroundRun({ modelId: "Xenova/modnet", task: "background-removal", dtype: "q4" }))).status, 200, "a curated model Forge runs for another task than the Hub's");
    const after = await backend.stored();
    assert.deepEqual([...new Set(after.runs.map((run) => run.record.modelId))], [repo("public"), "Xenova/modnet"], "one repo under two names counts as two models");

    backend.outage.convex = true;
    assert.equal((await send(good)).code, "upstream-failed");
    backend.outage.convex = false;

    const outside = { "Convex's requests": backend.seen.convex, "the Hub's requests": backend.seen.hub, "the server log": server.log(), "what is stored": after };
    for (const [place, content] of Object.entries(outside)) {
      const text = JSON.stringify(content);
      for (const trace of [MARKER, ADDRESS, "x-forwarded-for", "cookie"]) assert.ok(!text.includes(trace), `${trace} reached ${place}`);
      if (place !== "Convex's requests") assert.ok(!text.includes(SECRET), `the secret reached ${place}`);
    }
    assert.ok(!server.log().includes(owner), "a record reached the server log");

    const asked = backend.seen.hub.length + backend.seen.convex.length;
    for (const env of [{ NEXT_PUBLIC_CONVEX_URL: "", BENCHMARK_WRITE_SECRET: "" }, { NEXT_PUBLIC_CONVEX_URL: backend.url, BENCHMARK_WRITE_SECRET: "" }]) {
      const bare = await open(env);
      const answer = await bare.send(good);
      assert.deepEqual([answer.status, answer.json], [200, { result: "not-configured" }]);
      assert.equal((await bare.send({})).code, "invalid-request");
    }
    assert.equal(backend.seen.hub.length + backend.seen.convex.length, asked, "an unconfigured Forge still sent something out");
  } finally {
    for (const server of servers) server.stop();
    backend.close();
  }
}
