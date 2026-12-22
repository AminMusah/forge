import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { localFailure, verifyLocalConnection } = await importApp("lib/deployment/client.ts");

const OLLAMA = "http://localhost:11434/v1";

function visit(origin, serverAllowsLocal) {
  globalThis.window = { location: { origin } };
  globalThis.document = { documentElement: { getAttribute: (name) => (name === "data-local-endpoints" ? serverAllowsLocal : null) } };
}

const pages = [
  { name: "next dev on localhost", origin: "http://localhost:3105", allows: "true", works: true },
  { name: "next start on localhost", origin: "http://localhost:3105", allows: "false", works: false },
  { name: "a dev server opened from another origin", origin: "http://192.168.1.20:3105", allows: "true", works: false },
  { name: "a deploy", origin: "https://forge.test", allows: "false", works: false },
  { name: "a page that names no policy", origin: "http://localhost:3105", allows: null, works: false },
];

for (const { name, origin, allows, works } of pages) {
  test(`${name}: a localhost endpoint is ${works ? "called" : "refused before any request"}`, async (t) => {
    visit(origin, allows);
    const fetched = t.mock.method(globalThis, "fetch", async () => new Response("{}"));
    const code = await verifyLocalConnection(OLLAMA, "").then(() => null, (error) => error.code);
    assert.equal(code, works ? null : "local-when-hosted");
    assert.equal(fetched.mock.callCount(), works ? 1 : 0);
    assert.equal(localFailure(new TypeError("Failed to fetch")).code, works ? "local-unreachable" : "local-when-hosted");
  });
}
