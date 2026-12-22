import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { headLabel, uncommittedFiles } from "./harness.mjs";
import { selectChecks, unmetRequest, withoutAdapter } from "./selection.mjs";

const check = (id, layer, files, extra = {}) => ({ id, layer, feature: "chat", files, file: `scripts/verify/checks/${id}.mjs`, ...extra });
const ci = check("chat.ci", "ci", ["lib/chat.ts"]);
const gpu = check("chat.gpu", "gpu", ["lib/worker.ts", "lib/chat.ts"]);
const hub = check("models.hub", "ci", ["lib/models.ts"], { feature: "models", hub: true });
const all = [ci, gpu, hub];

function plan(request, { adapter = true } = {}) {
  let selection = selectChecks(all, request);
  if (!adapter) selection = withoutAdapter(selection);
  return { ran: selection.runnable.map((c) => c.id), unmet: unmetRequest(selection) };
}

test("naming a gpu check or the gpu layer runs it without --gpu", () => {
  assert.deepEqual(plan({ layer: "gpu" }), { ran: ["chat.gpu"], unmet: [] });
  assert.deepEqual(plan({ ids: ["chat.gpu", "chat.ci"] }), { ran: ["chat.gpu", "chat.ci"], unmet: [] });
});

test("a plain run leaves the gpu and Hub checks out and still counts", () => {
  assert.deepEqual(plan({}), { ran: ["chat.ci"], unmet: [] });
  assert.deepEqual(plan({ feature: "chat" }), { ran: ["chat.ci"], unmet: [] });
});

test("--hub alone runs the Hub checks", () => {
  assert.deepEqual(plan({ hub: true }), { ran: ["models.hub"], unmet: [] });
});

test("asking for the GPU where there is no adapter fails, even when other checks ran", () => {
  for (const request of [{ gpu: true }, { layer: "gpu" }, { ids: ["chat.ci", "chat.gpu"] }]) {
    const { unmet } = plan(request, { adapter: false });
    assert.equal(unmet.length, 1);
    assert.match(unmet[0], /^chat\.gpu .*no WebGPU adapter/);
  }
});

test("a named check that another option excludes fails, even when others ran", () => {
  assert.match(plan({ ids: ["chat.ci"], feature: "models" }).unmet[0], /^chat\.ci was named but did not run/);
  const mixed = plan({ ids: ["chat.ci", "models.hub"], changed: ["lib/chat.ts"] });
  assert.deepEqual(mixed.ran, ["chat.ci"]);
  assert.match(mixed.unmet[0], /^models\.hub was named but did not run/);
});

test("--changed passes when nothing covers the diff, and fails when only skipped checks do", () => {
  assert.deepEqual(plan({ changed: ["docs/notes.md"] }), { ran: [], unmet: [] });
  assert.deepEqual(plan({ changed: ["docs/notes.md"], gpu: true }), { ran: [], unmet: [] });
  assert.deepEqual(plan({ changed: ["docs/notes.md"], hub: true }), { ran: [], unmet: [] });
  assert.deepEqual(plan({ changed: ["lib/chat.ts"] }), { ran: ["chat.ci"], unmet: [] });
  assert.match(plan({ changed: ["lib/worker.ts"] }).unmet[0], /^chat\.gpu .*pass --gpu/);
});

test("run.mjs exits 1 when the options select nothing it can run", () => {
  for (const [args, says] of [
    [["--feature", "no-such-feature"], /NOT VERIFIED: no check matches/],
    [["home.gallery-is-curated", "--feature", "api"], /NOT VERIFIED: home\.gallery-is-curated was named but did not run/],
  ]) {
    const run = spawnSync(process.execPath, [path.join(import.meta.dirname, "run.mjs"), ...args], { encoding: "utf8" });
    assert.equal(run.status, 1, `${args.join(" ")} exited ${run.status}`);
    assert.match(run.stdout, says);
  }
});

test("a proof names a clean commit after the harness writes its own records, and not after any other change", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "forge-tree-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
  const records = ["scripts/verify/proofs.json", "scripts/verify/attestation.json"];
  git("init", "-q");
  for (const file of [...records, "lib/a.ts"]) write(file, "1\n");
  git("add", ".");
  git("commit", "-qm", "first");
  const sha = git("rev-parse", "HEAD").trim();

  for (const file of records) write(file, "2\n");
  assert.equal(headLabel(repo), sha);
  write("scripts/verify/checks/new.mjs", "1\n");
  assert.deepEqual(uncommittedFiles(repo), ["scripts/verify/checks/new.mjs"]);
  fs.rmSync(path.join(repo, "scripts/verify/checks"), { recursive: true });
  write("lib/a.ts", "2\n");
  assert.equal(headLabel(repo), `${sha}+dirty`);
});
