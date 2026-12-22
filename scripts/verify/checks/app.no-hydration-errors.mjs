import assert from "node:assert/strict";

export const id = "app.no-hydration-errors";
export const feature = "app";
export const layer = "ci";
export const mode = "both";
export const guards = [];
export const files = ["app/**", "components/**", "hooks/**", "lib/**", "next.config.ts", "package.json"];
export const asserts = "Every route loads with zero console errors, page errors or hydration warnings, under next start and next dev";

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

export async function run({ page, console: entries, evidence, stub }) {
  // Hydration is about the render, not the Hub's uptime: an empty search keeps a Hub outage from failing this check.
  await stub(/^https:\/\/huggingface\.co\/api\/models(\?|$)/, { status: 200, contentType: "application/json", body: "[]" });
  const problems = [];
  for (const route of ROUTES) {
    const before = entries.length;
    const response = await page.goto(route, { waitUntil: "networkidle" });
    assert.ok(response?.ok(), `${route} answers ${response?.status()}`);
    await page.waitForTimeout(500);
    await evidence.screenshot(route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home");
    for (const entry of entries.slice(before).filter(isProblem)) {
      problems.push(`${route}: [${entry.type}] ${entry.text.split("\n")[0].slice(0, 300)}${entry.url ? ` (${entry.url})` : ""}`);
    }
  }
  evidence.note("routes", ROUTES);
  assert.equal(problems.length, 0, `console problems:\n${problems.join("\n")}`);
}
