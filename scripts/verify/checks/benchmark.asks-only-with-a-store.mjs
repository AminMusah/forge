import assert from "node:assert/strict";

import { SECRET, startBuild } from "../benchmark-server.mjs";
import { importApp } from "../harness.mjs";

export const id = "benchmark.asks-only-with-a-store";
export const feature = "benchmark";
export const layer = "ci";
export const mode = "hosted";
export const guards = [];
export const files = [
  "app/layout.tsx",
  "app/globals.css",
  "components/benchmark/**",
  "components/chat/chat-input.tsx",
  "components/chat/chat-view.tsx",
  "components/hydration-gate.tsx",
  "components/modals/providers-modal.tsx",
  "components/ui/switch.tsx",
  "hooks/use-run-sharing-store.ts",
  "lib/benchmark/**",
  "lib/deployment/**",
  "lib/persisted.ts",
  "scripts/verify/benchmark-server.mjs",
  "package.json",
];
export const asserts =
  "A server with a benchmark store shows the notice and the switch, in both themes and at 390 px, with the composer in view, two equal buttons and both reachable by keyboard; its pages hold neither the store's address nor its secret, and opening them sends nothing. A server without a store shows neither and sends nothing";

const STORE_URL = "https://verify-only-store.convex.cloud";
const VIEWS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };

export async function run({ page, baseURL, context, evidence }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const model = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  const chat = { id: "verify-chat", title: "Verify chat", updatedAt: "2026-01-01", modelId: model.id, messages: [] };
  await context.addInitScript((chat) => localStorage.setItem("forge-chats", JSON.stringify({ state: { chats: [chat] }, version: 1 })), chat);
  const posts = [];
  context.on("request", (request) => request.url().endsWith("/api/runs") && posts.push(request.url()));

  const notice = page.getByRole("region", { name: "Sharing benchmark results" });
  const toggle = page.getByRole("switch", { name: "Share benchmark results" });
  const composer = page.getByRole("textbox");
  const openSettings = async () => {
    const button = page.getByRole("button", { name: /^Providers/ });
    if (!(await button.isVisible())) await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
    await button.click();
    await page.getByRole("heading", { name: "Codegen provider" }).waitFor();
  };
  const inView = async (locator) => {
    const box = await locator.boundingBox();
    const { width, height } = page.viewportSize();
    return Boolean(box) && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
  };

  await page.goto(`${baseURL}/c/${chat.id}`);
  await composer.waitFor();
  await openSettings();
  assert.equal(await notice.count(), 0, "a Forge without a store asks about one");
  assert.equal(await toggle.count(), 0, "a Forge without a store has a switch for it");

  const store = await startBuild({ env: { NEXT_PUBLIC_CONVEX_URL: STORE_URL, BENCHMARK_WRITE_SECRET: SECRET }, hubURL: STORE_URL });
  try {
    const url = `${store.baseURL}/c/${chat.id}`;
    const html = await (await context.request.get(url.replace(new URL(url).hostname, "127.0.0.1"))).text();
    for (const secret of [SECRET, STORE_URL]) assert.ok(!html.includes(secret), "the page holds the store's address or secret");

    for (const [view, size] of Object.entries(VIEWS)) {
      await page.setViewportSize(size);
      for (const theme of ["dark", "light"]) {
        await page.goto(url);
        await page.evaluate((theme) => {
          localStorage.setItem("theme", theme);
          localStorage.removeItem("forge-run-sharing");
        }, theme);
        await page.reload();
        await notice.waitFor();
        assert.ok(await inView(notice), `${view}: the notice is cut off`);
        assert.ok(await inView(composer), `${view}: the notice pushed the composer out of view`);
        const [off, on] = await Promise.all(["Don't share", "Keep sharing"].map((name) => notice.getByRole("button", { name }).evaluate((button) => ({ className: button.className, height: button.offsetHeight }))));
        assert.deepEqual(off, on, `${view}: one answer looks more important than the other`);
        await evidence.screenshot(`notice-${view}-${theme}`);
        await openSettings();
        assert.equal(await toggle.isChecked(), true, "sharing is on until someone turns it off");
        await toggle.scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        assert.ok(await inView(toggle), `${view}: the switch can't be reached`);
        await evidence.screenshot(`switch-${view}-${theme}`);
      }
    }

    await page.setViewportSize(VIEWS.desktop);
    await page.reload();
    await notice.waitFor();
    await composer.fill("a draft");
    const live = await notice.evaluate((section) => section.closest("[aria-live]")?.getAttribute("aria-live"));
    assert.equal(live, "polite", "a screen reader never hears about the notice");
    await page.getByRole("button", { name: "Toggle Sidebar" }).first().focus();
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "Don't share");
    await page.keyboard.press("Tab");
    assert.equal(await focused(), "Keep sharing");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await notice.waitFor({ state: "detached" });
    assert.equal(await composer.inputValue(), "a draft", "answering disturbed the composer");
    await openSettings();
    assert.equal(await toggle.isChecked(), false);
    await toggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await toggle.isChecked(), true);
    await page.reload();
    await composer.waitFor();
    assert.equal(await notice.count(), 0, "someone who answered is asked again");
    assert.deepEqual(posts, [], "opening a page asked the server about its store");
  } finally {
    store.stop();
  }
}
