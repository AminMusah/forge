import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { seedRequests } from "../playground.mjs";

export const id = "lifetime.codegen";
export const feature = "playground";
export const layer = "ci";
export const mode = "local";
export const guards = [
  "d0ef1bde3321a6eac733bfc0db6b4dee6846cfe7",
  "99913be1cfdbac5066228522b3b93aaf1b69a601",
  "397440b7fbcf027d4920cba97f5770b3ece44df4",
];
export const files = [
  "components/chat/playground-view.tsx",
  "lib/lifetime.ts",
  "lib/playground/codegen-client.ts",
  "lib/api/client.ts",
  "next.config.ts",
];
export const asserts =
  "Opening a new playground under next dev (StrictMode mounts it twice) leaves exactly one codegen request in flight and the status reads generating, never 'Stopped'; leaving the page aborts that request";

const SETTLE_MS = 2_000;

export async function run({ page, context, evidence, stub }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const model = defaultModels.find((m) => m.task === "object-detection" && m.runtime === "browser");
  await seedRequests(context, model, ["lifetime"]);

  const requests = [];
  // Held, never answered: a slow provider. Only the page can end these requests.
  await stub((url) => url.pathname === "/api/codegen", (route) => {
    requests.push({ request: route.request(), aborted: false });
  });
  page.on("requestfailed", (request) => {
    const held = requests.find((r) => r.request === request);
    if (held) held.aborted = true;
  });
  const live = () => requests.filter((r) => !r.aborted);

  await page.goto("/c/verify-lifetime");
  await page.waitForFunction(() => document.readyState === "complete");
  await page.getByRole("link", { name: "New chat" }).waitFor();
  const deadline = Date.now() + 30_000;
  while (requests.length === 0 && Date.now() < deadline) await page.waitForTimeout(100);
  await page.waitForTimeout(SETTLE_MS);

  const status = page.getByText(/^Stopped$/).or(page.getByText(/Generating/));
  const shown = await status.first().textContent({ timeout: 5_000 }).catch(() => null);
  await evidence.screenshot("mounted");
  evidence.note("codegen requests after mount", `${requests.length} sent, ${live().length} in flight`);
  evidence.note("status after mount", shown);
  assert.equal(live().length, 1, `opening a new playground should leave exactly 1 codegen request in flight; ${requests.length} were sent and ${live().length} are in flight`);
  assert.doesNotMatch(shown ?? "", /Stopped/, "a superseded run wrote 'Stopped' over the live generation");
  assert.match(shown ?? "", /Generating/, "the playground should say it is generating while its request is in flight");

  const [inFlight] = live();
  await page.getByRole("link", { name: "New chat" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  const abortDeadline = Date.now() + 5_000;
  while (!inFlight.aborted && Date.now() < abortDeadline) await page.waitForTimeout(100);
  await evidence.screenshot("left");
  evidence.note("after leaving", `${live().length} codegen request(s) still in flight`);
  assert.ok(inFlight.aborted, "leaving the playground mid-generation should abort its codegen request");
}
