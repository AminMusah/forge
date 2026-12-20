import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { TRAP_MODEL, seedTrapStores, stubTrapRepo, triggerTrap } from "../trap.mjs";

export const id = "models.broken-is-quarantined";
export const feature = "models";
export const layer = "gpu";
export const mode = "hosted";
export const guards = ["69f7771dddcd164dd1be1ef33750c539dbb35ce6"];
export const files = [
  "hooks/use-model-store.ts",
  "lib/forge-error.ts",
  "lib/browser-models/**",
  "lib/playground/**",
  "components/chat/chat-placeholder.tsx",
  "components/chat/model-chip.tsx",
  "app/models/downloaded/**",
  "scripts/verify/trap.mjs",
];
export const asserts =
  "After a Hub model the user opened traps ONNX Runtime, a reload no longer offers it on the landing page or in the model picker, the Downloaded page offers Remove for it, and the store records it as broken";
export const timeoutMs = 10 * 60_000;

export async function run({ page, evidence, stub }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const chat = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  await stubTrapRepo(stub);
  await seedTrapStores(page, { models: defaultModels });
  evidence.note("trap", await triggerTrap(page));

  const problems = [];
  // A full load: what the user sees next time, from the persisted store and a fresh worker.
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const home = page.getByRole("heading", { name: "Test open models without the setup" }).locator("xpath=ancestor::div[2]");
  if ((await home.getByText(TRAP_MODEL.name).count()) > 0) problems.push(`the landing page still shows ${TRAP_MODEL.name}`);

  await home.getByRole("button").filter({ hasText: chat.name }).click();
  await page.getByRole("button", { name: chat.name }).click();
  const items = page.getByRole("menuitem");
  await items.first().waitFor();
  await evidence.screenshot("picker");
  if ((await items.filter({ hasText: TRAP_MODEL.name }).count()) > 0) problems.push(`the model picker still offers ${TRAP_MODEL.name}`);
  await page.keyboard.press("Escape");

  await page.goto("/models/downloaded");
  const row = page.getByRole("listitem").filter({ hasText: TRAP_MODEL.id });
  await page.getByText("Checking…").waitFor({ state: "detached" });
  await evidence.screenshot("downloaded");
  if ((await row.getByRole("button", { name: /^Remove\b/ }).count()) === 0) problems.push(`the Downloaded page offers no Remove for ${TRAP_MODEL.id}`);

  const health = await page.evaluate((id) => JSON.parse(localStorage.getItem("forge-models") ?? "{}").state?.learned?.[id]?.health, TRAP_MODEL.id);
  evidence.note("health", health ?? null);
  if (health?.status !== "broken") problems.push(`the model store does not record ${TRAP_MODEL.id} as broken (learned health: ${JSON.stringify(health ?? null)})`);

  assert.deepEqual(problems, [], problems.join("\n"));
}
