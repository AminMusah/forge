import assert from "node:assert/strict";
import { test } from "node:test";

import { sizesIn, withinTolerance } from "./catalog.mjs";
import { checksForFiles, fakeOpenAI, globToRegExp, ledgerProblems, loadChecks, moduleHash } from "./harness.mjs";

test("globs match the way check `files` read", () => {
  assert.ok(globToRegExp("app/**").test("app/c/[chatId]/page.tsx"));
  assert.ok(globToRegExp("app/**/page.tsx").test("app/page.tsx"));
  assert.ok(globToRegExp("app/**/page.tsx").test("app/models/downloaded/page.tsx"));
  assert.ok(!globToRegExp("app/**/page.tsx").test("app/xpage.tsx"));
  assert.ok(globToRegExp("lib/*.ts").test("lib/models.ts"));
  assert.ok(!globToRegExp("lib/*.ts").test("lib/playground/bridge.ts"));
  assert.ok(!globToRegExp("lib/models.ts").test("lib/modelsXts"));
});

test("--changed selects by globs, by the check file itself, and selects everything on a harness change", () => {
  const a = { id: "a", file: "scripts/verify/checks/a.mjs", files: ["lib/models.ts"] };
  const b = { id: "b", file: "scripts/verify/checks/b.mjs", files: ["components/**"] };
  const ids = (files) => checksForFiles([a, b], files).map((c) => c.id);
  assert.deepEqual(ids(["lib/models.ts"]), ["a"]);
  assert.deepEqual(ids(["components/chat/chat-view.tsx"]), ["b"]);
  assert.deepEqual(ids(["scripts/verify/checks/b.mjs"]), ["b"]);
  assert.deepEqual(ids(["scripts/verify/run.mjs"]), ["a", "b"]);
  assert.deepEqual(ids(["scripts/verify/proofs.json", "README.md"]), []);
});

test("every check module loads and validates", async () => {
  const checks = await loadChecks();
  assert.ok(checks.length >= 2);
  for (const check of checks) assert.equal(check.file, `scripts/verify/checks/${check.id}.mjs`);
});

test("shown sizes parse the way Forge writes them, in binary units like formatBytes", () => {
  const MiB = 1024 * 1024;
  assert.deepEqual(sizesIn("483 MB download").map((s) => s.bytes), [483 * MiB]);
  assert.deepEqual(sizesIn("Runs in your browser on WebGPU · ~400MB first use").map((s) => s.bytes), [400 * MiB]);
  assert.deepEqual(sizesIn("2.7GB").map((s) => s.bytes), [2.7 * 1024 * MiB]);
  assert.deepEqual(sizesIn("Detects objects in images · runs on your GPU"), []);
  assert.ok(withinTolerance(189 * MiB, 182.8 * MiB));
  assert.ok(!withinTolerance(58 * MiB, 102.9 * MiB));
});

test("the ledger is stale when a guarded check is unproven or edited", async () => {
  const [check] = (await loadChecks()).filter((c) => c.guards.length);
  const proofs = check.guards.map((guard) => ({ guard, redOnParent: true, greenOnHead: true }));
  assert.deepEqual(ledgerProblems([check], { [check.id]: { module: moduleHash(check), proofs } }), []);
  assert.match(ledgerProblems([check], {})[0], /no proof recorded; re-run node scripts\/verify\/prove\.mjs/);
  assert.match(ledgerProblems([check], { [check.id]: { module: "sha256:old", proofs } })[0], /changed since it was proven/);
  assert.match(ledgerProblems([check], { [check.id]: { module: moduleHash(check), proofs: [{ ...proofs[0], redOnParent: false }, ...proofs.slice(1)] } })[0], /not red on its parent/);
  assert.match(ledgerProblems([], { gone: {} })[0], /no such check exists/);
});

test("fakeOpenAI streams the tokens as OpenAI SSE chunks and records the request", async () => {
  const fake = await fakeOpenAI({ tokens: ["Hel", "lo"] });
  try {
    const res = await fetch(`${fake.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fake-model", stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const events = (await res.text()).split("\n\n").filter(Boolean);
    assert.equal(events.at(-1), "data: [DONE]");
    const text = events.slice(0, -1).map((e) => JSON.parse(e.slice(6)).choices[0].delta.content ?? "").join("");
    assert.equal(text, "Hello");
    assert.equal(fake.requests[0].body.messages[0].content, "hi");
  } finally {
    await fake.close();
  }
});
