#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { MODES, PROFILE_DIR, ROOT, RUNS_DIR, git, removeWorktree, stopServer, verifyWorktrees } from "./harness.mjs";

const { values } = parseArgs({ options: { fresh: { type: "boolean" } } });

for (const mode of MODES) {
  const record = stopServer(mode);
  if (record) console.log(`stopped the ${mode} server (pid ${record.pid}, port ${record.port})`);
}

for (const worktree of verifyWorktrees()) {
  removeWorktree(worktree);
  console.log(`removed worktree ${worktree}`);
}
git(["worktree", "prune"]);

if (values.fresh && fs.existsSync(PROFILE_DIR)) {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true, maxRetries: 5 });
  console.log("removed the Chrome profile (cold model cache next GPU run)");
}

console.log(`evidence kept in ${path.relative(ROOT, RUNS_DIR)}`);
