import assert from "node:assert/strict";

import { SECRET, liveStore, startBuild } from "../benchmark-server.mjs";
import { chatRun, playgroundRun } from "../run-record.mjs";

export const id = "benchmark.leaderboard";
export const feature = "benchmark";
export const layer = "ci";
export const mode = "hosted";
export const guards = [];
export const files = [
  "app/benchmark/**",
  "app/layout.tsx",
  "components/benchmark/**",
  "components/sidebar/**",
  "components/ui/button.tsx",
  "components/ui/dropdown-menu.tsx",
  "convex/**",
  "hooks/use-convex-client.ts",
  "hooks/use-open-model.ts",
  "hooks/use-own-benchmark-store.ts",
  "lib/benchmark/**",
  "lib/browser-models/run-record.ts",
  "lib/browser-models/webgpu.ts",
  "lib/client-env.ts",
  "lib/deployment/**",
  "lib/models.ts",
  "scripts/verify/benchmark-server.mjs",
  "scripts/verify/run-record.mjs",
  "package.json",
];
export const asserts =
  "The benchmark page opens on the visitor's GPU group and ranks models by standard runs of the newest workload and library only: near ties share a range of places, one benchmark shows its speed but gets no place, an unreliable model is flagged and last, and real use is shown unranked. Filters, another group and a new run change it live. An empty group offers a benchmark, a store that fails or can't be reached says so, and a Forge without a store shows a message and no menu entry. It fits 390 px and works from the keyboard";

const STORE_URL = "https://verify-only-store.convex.cloud";
const INTEL = { vendor: "intel", architecture: "gen-12lp" };
const APPLE = { vendor: "apple", architecture: "metal-3" };
const QWEN = "onnx-community/Qwen2.5-0.5B-Instruct";

const times = (count, record) => Array.from({ length: count }, () => record);
const standardChat = (modelId, decodeTokensPerSecond, count, fields = {}) =>
  times(count, chatRun({ modelId, origin: { kind: "standard", workload: "chat-v1" }, ...fields, work: { newTokens: 128, decodeTokensPerSecond } }));
const loads = (modelId, worked, failed) => [
  ...times(worked, chatRun({ modelId, load: { source: "cache", ms: 900, phases: null }, work: { kind: "load" } })),
  ...times(failed, chatRun({ modelId, outcome: { result: "failed", phase: "load", code: "out-of-memory" } })),
];

const RECORDS = [
  ...standardChat("org/clearly-fastest", 60, 6),
  ...standardChat(QWEN, 20, 7),
  ...loads(QWEN, 30, 0),
  ...times(8, chatRun({ modelId: QWEN, work: { decodeTokensPerSecond: 300 } })),
  ...standardChat("org/near-tie", 23, 5),
  ...standardChat("org/firefox-only", 5, 5, { engine: "gecko", os: "linux" }),
  ...standardChat("org/one-benchmark", 200, 1),
  chatRun({ modelId: "org/one-benchmark", work: { firstRun: true } }),
  ...standardChat("org/breaks", 90, 6),
  ...loads("org/breaks", 14, 11),
  // Only the store sees these versions: /api/runs refuses a library it doesn't run.
  ...standardChat("org/old-library", 500, 9, { transformers: "4.1.0" }),
  ...standardChat("org/old-workload", 400, 9, { origin: { kind: "standard", workload: "chat-v0" } }),
  ...standardChat("org/on-apple", 80, 5, { gpu: APPLE }),
  ...times(5, playgroundRun({ origin: { kind: "standard", workload: "playground-v1" }, work: { inferenceMs: 40 } })),
  ...times(5, playgroundRun({ modelId: "org/slower-segmenter", origin: { kind: "standard", workload: "playground-v1" }, work: { inferenceMs: 1500 } })),
];

export async function run({ page, context, baseURL, evidence, stub }) {
  await stub(/^https:\/\/huggingface\.co\//, { status: 404, body: "Entry not found" });
  await context.addInitScript((info) => {
    localStorage.setItem("forge-run-sharing", JSON.stringify({ state: { answer: "off" }, version: 1 }));
    const own = (modelId, transformers) => JSON.stringify([modelId, "text-generation", "q4", "webgpu", "intel/gen-12lp", transformers, "chat-v1"]);
    const speeds = { [own("onnx-community/Qwen2.5-0.5B-Instruct", "4.2.0")]: 17.4, [own("org/near-tie", "4.1.0")]: 99 };
    localStorage.setItem("forge-own-benchmarks", JSON.stringify({ state: { speeds }, version: 1 }));
    const adapter = { info: { ...info, device: "0x9a49", description: "A laptop" }, features: new Set(), limits: {} };
    Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => ({ requestAdapter: async () => adapter }) });
  }, INTEL);

  const table = page.getByRole("table");
  const menuEntry = page.getByRole("link", { name: "Benchmark", exact: true });
  /** [rank, model, key speed] of every row, as shown. */
  const rows = () =>
    table.getByRole("row").filter({ has: page.getByRole("rowheader") }).evaluateAll((all) =>
      all.map((tr) => [...tr.children].slice(0, 3).map((cell, i) => (i === 1 ? cell.firstElementChild.textContent : cell.innerText.replace(/\s+/g, " ").trim())))
    );
  const rowOf = (modelId) => table.getByRole("row").filter({ has: page.getByRole("rowheader", { name: modelId }) });
  const until = async (read, expected, message) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const now = await read();
      if (JSON.stringify(now) === JSON.stringify(expected) || Date.now() > deadline) return assert.deepEqual(now, expected, message);
      await page.waitForTimeout(100);
    }
  };
  const pick = async (label, option) => {
    await page.getByRole("button", { name: `${label}:` }).click();
    await page.getByRole("menuitemradio", { name: option, exact: true }).click();
  };
  const sidewaysScroll = () =>
    page.evaluate(() => {
      const wide = (el) => el.scrollWidth > el.clientWidth && (el === document.documentElement || ["auto", "scroll"].includes(getComputedStyle(el).overflowX));
      return [document.documentElement, ...document.querySelectorAll("*")].filter(wide).map((el) => el.className);
    });

  await page.goto(`${baseURL}/benchmark`);
  await page.getByRole("heading", { name: "No results here" }).waitFor();
  assert.equal(await menuEntry.count(), 0, "a Forge without a store has a menu entry for nothing");

  const store = await liveStore(context, STORE_URL);
  await store.write(RECORDS);
  const server = await startBuild({ env: { NEXT_PUBLIC_CONVEX_URL: STORE_URL, BENCHMARK_WRITE_SECRET: SECRET }, hubURL: STORE_URL });
  try {
    // Opening a model needs a secure context, which http is on localhost only.
    const board = `http://localhost:${new URL(server.baseURL).port}/benchmark`;
    await page.goto(board);
    // The store keeps a speed to within 2%, so 90 reads 89.
    const start = [
      ["1", "org/clearly-fastest", "60 6 benchmarks"],
      ["2–3 2 to 3", QWEN, "20 7 benchmarks"],
      ["2–3 2 to 3", "org/near-tie", "23 5 benchmarks"],
      ["4", "org/firefox-only", "5.1 5 benchmarks"],
      ["1 more benchmark to rank", "org/one-benchmark", "203 1 of 2 benchmarks"],
      ["2 more benchmarks to rank", "org/old-workload", "0 of 2 benchmarks"],
      ["Not ranked", "org/breaks", "89 6 benchmarks"],
    ];
    await until(rows, start, "the visitor's own group, ranked");
    const asked = store.state.asked.filter(({ path }) => path.endsWith("forGroup"));
    assert.deepEqual(asked.map(({ args }) => args.gpu), asked.map(() => INTEL), "the page asked for another group than the visitor's, or sent more of the GPU's name");
    assert.ok(await page.getByRole("button", { name: "GPU group: intel gen-12lp GPUs (yours)" }).isVisible());

    assert.match(await rowOf("org/breaks").innerText(), /Low reliability/);
    assert.match(await rowOf("org/breaks").innerText(), /56% of 25 loads/);
    assert.equal(await table.getByText("Low reliability").count(), 1, "a reliable or unknown model is flagged");
    assert.match(await rowOf("org/one-benchmark").innerText(), /1 of 5 uses\s+2 of 20 tries/, "the first reply after a load is missing from real use");
    assert.match(await rowOf(QWEN).innerText(), /q4 · WebGPU · 756MB download/);
    assert.match(await rowOf(QWEN).innerText(), /30\d 8 uses/, "real use is missing");
    assert.match(await rowOf(QWEN).innerText(), /100% of 30 loads/);
    assert.match(await rowOf(QWEN).innerText(), /Yours: 17 tokens\/s/, "the visitor's own result is missing");
    assert.equal(await table.getByText("Yours:").count(), 1, "a result from another transformers.js is shown as comparable");
    await rowOf("org/near-tie").getByText("size unknown").waitFor();
    assert.ok(await table.getByRole("columnheader", { name: "Real use typical, not ranked" }).isVisible(), "real-use speed looks ranked");
    const help = page.getByRole("button", { name: "How to read this" });
    const helpText = page.getByRole("dialog", { name: "How to read this" });
    assert.equal(await helpText.count(), 0);
    await help.focus();
    await page.keyboard.press("Enter");
    await helpText.waitFor();
    const words = await page.locator("body").innerText();
    assert.match(words, /the speeds are within 25%/);
    assert.match(words, /transformers\.js 4\.2\.0 and the chat-v1 benchmark\. One result from older versions is left out\./);
    assert.match(words, /takes 2 benchmarks, and each browser/);
    assert.match(words, /never changes the rank/);
    assert.ok(!/\d+ (people|users|visitors|devices)/.test(words), "a count of runs is called something else");
    await page.keyboard.press("Escape");
    await helpText.waitFor({ state: "detached" });
    assert.ok(await help.evaluate((el) => el === document.activeElement), "closing the help loses the keyboard's place");

    await store.write(standardChat("org/one-benchmark", 200, 1));
    await until(async () => (await rows())[0], ["1", "org/one-benchmark", "203 2 benchmarks"], "a second benchmark didn't show without a reload");

    await pick("Browser", "Firefox");
    await until(rows, [["1", "org/firefox-only", "5.1 5 benchmarks"]], "the browser filter");
    await pick("System", "macOS");
    await page.getByRole("heading", { name: "No results match these filters" }).waitFor();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await until(async () => (await rows()).length, start.length, "clearing the filters");
    await pick("System", "Linux");
    await until(rows, [["1", "org/firefox-only", "5.1 5 benchmarks"]], "the system filter");
    await pick("System", "All systems");

    await pick("GPU group", "apple metal-3 GPUs");
    await until(rows, [["1", "org/on-apple", "79 5 benchmarks"]], "another group with data");
    assert.equal(await table.getByText("Yours:").count(), 0, "the visitor's result is shown for a GPU it wasn't measured on");
    await pick("Task", "Image Segmentation");
    await page.getByRole("heading", { name: "No Image Segmentation results on apple metal-3 GPUs yet" }).waitFor();
    await page.getByRole("button", { name: "Show my GPU group" }).click();
    await until(rows, [["1", "Xenova/segformer-b0-finetuned-ade-512-512", "41 ms 5 benchmarks"], ["2", "org/slower-segmenter", "1.5 s 5 benchmarks"]], "a playground task ranks the shortest time first");

    await page.getByRole("button", { name: "Task:" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitemradio", { name: "Image Segmentation" }).waitFor();
    await page.keyboard.type("Object");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "No Object Detection results on intel gen-12lp GPUs yet" }).waitFor();
    await evidence.screenshot("empty");
    await page.getByRole("button", { name: "Benchmark DETR ResNet-50 (local)" }).click();
    await page.getByRole("dialog", { name: "Benchmark on my device" }).waitFor();
    await page.getByRole("button", { name: "Not now" }).click();

    for (const [view, size] of Object.entries({ desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } })) {
      await page.setViewportSize(size);
      for (const theme of ["dark", "light"]) {
        await page.evaluate((theme) => localStorage.setItem("theme", theme), theme);
        await page.goto(board);
        await table.waitFor();
        await page.waitForTimeout(300);
        assert.deepEqual(await sidewaysScroll(), [], `${view}: something scrolls sideways`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 0, `${view}: the document scrolls behind the page`);
        await evidence.screenshot(`table-${view}-${theme}`);
        await help.click();
        await helpText.waitFor();
        await page.waitForTimeout(300);
        const box = await helpText.boundingBox();
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height, `${view}: the help runs off the screen`);
        await evidence.screenshot(`help-${view}-${theme}`);
        await page.keyboard.press("Escape");
        await helpText.waitFor({ state: "detached" });
      }
    }
    assert.ok(await table.getByText("Real use, typical, not ranked").first().isVisible(), "a phone leaves values out");
    assert.equal((await rows()).length, start.length);

    store.down();
    await page.getByText("Connection lost. These results may be out of date.").waitFor();
    assert.ok(await table.isVisible(), "losing the connection took the results away");
    store.up();
    await page.getByText("Connection lost").waitFor({ state: "detached", timeout: 30_000 });
    store.state.failing = true;
    await store.refresh();
    await page.getByRole("heading", { name: "The results couldn't be read" }).waitFor();
    store.state.failing = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await table.waitFor();
    store.down();
    await page.goto(board);
    await page.getByText("Can't reach the benchmark store. Trying again.").waitFor();
    store.up();
    await table.waitFor({ timeout: 30_000 });

    await page.setViewportSize({ width: 1280, height: 800 });
    await menuEntry.waitFor();
    await rowOf("org/near-tie").getByRole("button", { name: "Use in chat: org/near-tie" }).click();
    await page.waitForURL(/\/c\//);
    await page.locator("form").getByRole("button", { name: /near-tie/ }).waitFor();
    await until(async () => store.open(), 0, "the store's connection outlives the page");
  } finally {
    server.stop();
  }
}
