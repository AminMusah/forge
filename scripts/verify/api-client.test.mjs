import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { importApp } from "./harness.mjs";

const { callApi, api, streamFetch } = await importApp("lib/api/client.ts");
const { routes } = await importApp("lib/api/routes.ts");
const { ForgeError } = await importApp("lib/forge-error.ts");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function answer(status, body, contentType = "application/json") {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": contentType } });
  };
  return sent;
}

const signal = new AbortController().signal;
const body = { task: "object-detection", request: "count the cats" };

test("a route's own failure keeps its code and its copy", async () => {
  answer(402, new ForgeError("allowance-spent", "You've used your free playgrounds.").toWire());
  const r = await api.codegen(body, { signal });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "allowance-spent");
  assert.equal(r.error.message, "You've used your free playgrounds.");
});

test("an edge rejection reads as edge-rejected whatever its shape (c783e0e, 38f7b9e)", async () => {
  for (const [shape, payload, type] of [
    ["html", "<!DOCTYPE html><h1>Forbidden</h1>", "text/html"],
    ["object error", { error: { message: "Forbidden" } }, "application/json"],
    ["string error", { error: "Forbidden" }, "application/json"],
  ]) {
    answer(403, payload, type);
    const r = await api.codegen(body, { signal });
    assert.equal(r.error.code, "edge-rejected", shape);
    assert.doesNotMatch(r.error.message, /object Object|Unexpected token/, shape);
  }
});

test("a code the contract doesn't list is not trusted as the route's answer", async () => {
  answer(401, new ForgeError("needs-token").toWire());
  const r = await api.codegen(body, { signal });
  assert.equal(r.error.code, "unknown");
});

test("success is parsed with the contract, and a body it doesn't describe is a failure", async () => {
  const sent = answer(200, { code: "export default function App() {}" });
  const r = await api.codegen(body, { signal });
  assert.deepEqual(r, { ok: true, value: { code: "export default function App() {}" } });
  assert.equal(sent[0].url, "/api/codegen");
  assert.deepEqual(JSON.parse(sent[0].init.body), body);
  answer(200, { code: "" });
  assert.equal((await api.codegen(body, { signal })).ok, false);
});

test("GET and DELETE send no body", async () => {
  const sent = answer(200, { hasToken: true });
  assert.deepEqual(await api.token.status({ signal }), { ok: true, value: { hasToken: true } });
  assert.equal(sent[0].init.method, "GET");
  assert.equal(sent[0].init.body, undefined);
  answer(200, { hasProvider: false });
  assert.deepEqual(await callApi(routes.chatProvider.clear, undefined, { signal }), { ok: true, value: { hasProvider: false } });
});

test("no answer at all is a network failure, but a stop still rejects", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  assert.equal((await api.token.status({ signal })).error.code, "network");
  const stopped = new AbortController();
  globalThis.fetch = async () => {
    stopped.abort();
    throw new DOMException("The operation was aborted.", "AbortError");
  };
  await assert.rejects(api.token.status({ signal: stopped.signal }), { name: "AbortError" });
});

test("the chat transport's fetch throws the route's ForgeError, so onError can read the code", async () => {
  answer(200, "data: {}");
  assert.equal(await (await streamFetch("/api/chat", { method: "POST" })).text(), "data: {}");
  answer(401, new ForgeError("needs-token").toWire());
  await assert.rejects(streamFetch("/api/chat", { method: "POST" }), (e) => e instanceof ForgeError && e.code === "needs-token");
  answer(403, "<html>blocked</html>", "text/html");
  await assert.rejects(streamFetch("/api/chat", { method: "POST" }), (e) => e.code === "edge-rejected");
});
