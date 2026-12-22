import assert from "node:assert/strict";

import { curatedPlaygroundModels, seedPlaygrounds } from "../playground.mjs";

export const id = "app.no-hydration-errors";
export const feature = "app";
export const layer = "ci";
export const mode = "both";
export const guards = [];
export const files = ["app/**", "components/**", "hooks/**", "lib/**", "scripts/verify/playground.mjs", "next.config.ts", "package.json"];
export const asserts =
  "Every route loads with zero console errors, page errors or hydration warnings, under next start and next dev, for a new visitor on a desktop and for a returning one on a phone with the light theme and a stored playground";

const ROUTES = [
  "/",
  "/models",
  "/models/downloaded",
  "/benchmark",
  "/c/verify-unknown-chat",
  "/p?task=object-detection&model=Xenova/detr-resnet-50",
];

const isProblem = (entry) =>
  entry.type === "error" || entry.type === "pageerror" || (entry.type === "warning" && /hydrat/i.test(entry.text));

export async function run({ page, context, console: entries, evidence, stub }) {
  // Hydration is about the render, not the Hub's uptime: an empty search keeps a Hub outage from failing this check.
  await stub(/^https:\/\/huggingface\.co\/api\/models(\?|$)/, { status: 200, contentType: "application/json", body: "[]" });
  const problems = [];
  const visit = async (route, visitor) => {
    const before = entries.length;
    const response = await page.goto(route, { waitUntil: "networkidle" });
    assert.ok(response?.ok(), `${route} answers ${response?.status()}`);
    await page.waitForTimeout(500);
    await evidence.screenshot(`${visitor}-${route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home"}`);
    for (const entry of entries.slice(before).filter(isProblem)) {
      problems.push(`${visitor} ${route}: [${entry.type}] ${entry.text.split("\n")[0].slice(0, 300)}${entry.url ? ` (${entry.url})` : ""}`);
    }
  };

  for (const route of ROUTES) await visit(route, "new");

  // What storage and the viewport hold is unknown to the server, so reading either during render only breaks here.
  const [{ model }] = await curatedPlaygroundModels();
  const playground = (await seedPlaygrounds(context, [model]))(model);
  await context.addInitScript(() => {
    if (window.top === window) localStorage.setItem("theme", "light");
  });
  await page.setViewportSize({ width: 390, height: 800 });
  for (const route of ["/", playground]) await visit(route, "returning");
  await page.locator('iframe[title="Generated playground"]').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains("light")), "a returning visitor's light theme is applied");

  evidence.note("routes", [...ROUTES, playground]);
  assert.equal(problems.length, 0, `console problems:\n${problems.join("\n")}`);
}
