#!/usr/bin/env node
import { parseArgs } from "node:util";

import { baseURLFor, launchServer } from "./harness.mjs";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "hosted" },
    port: { type: "string", default: "auto" },
  },
});

try {
  const record = await launchServer(values.mode, {
    port: values.port === "auto" ? undefined : Number(values.port),
  });
  console.log(`${record.mode} server ready: ${baseURLFor(record)} (pid ${record.pid}, log ${record.log})`);
  if (record.mode === "hosted") console.log("Open it in the harness browser: forge.test resolves to 127.0.0.1 only there. From a shell use http://127.0.0.1:" + record.port);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
