import { importApp } from "./harness.mjs";
import { RED, colourModelFiles, ownModelButton, pickFolder, plainPng, withFolders } from "./local-model.mjs";
import { outOfReach, pretendWebGPU, seedBrowser, settle } from "./layout.mjs";
import { standInModel, steerModel } from "./stand-in-model.mjs";

/** `short` is a phone with its keyboard up, `landscape` a phone on its side. */
export const SCREENS = {
  phone: { width: 390, height: 844 },
  short: { width: 390, height: 480 },
  landscape: { width: 844, height: 390 },
};

const LONG_TITLE = "Compare the two smallest segmentation models on photos of a crowded street market at night";

/** Enough chats to fill the search dialog, and a downloaded model to remove. */
export async function seedDialogs(page, context) {
  const { defaultModels } = await importApp("lib/models.ts");
  const chatModel = defaultModels.find((m) => m.task === "text-generation" && m.runtime === "browser");
  await pretendWebGPU(context);
  await standInModel(context);
  await seedBrowser(page, {
    chats: Array.from({ length: 30 }, (_, i) => ({
      id: `verify-${i}`,
      title: i ? `Earlier chat ${i}` : LONG_TITLE,
      updatedAt: "2026-01-01",
      modelId: chatModel.id,
      messages: [{ id: `verify-${i}-request`, role: "user", content: "hi" }],
    })),
    downloads: [{ modelId: chatModel.id, bytes: 500_000_000 }],
  });
}

async function clickInSidebar(page, name) {
  await page.goto("/");
  await settle(page);
  const button = page.getByRole("button", { name });
  if (!(await button.isVisible())) await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
  await button.click();
}

async function chooseChatOption(page, option) {
  await clickInSidebar(page, /^Chats$/);
  await page.getByRole("button", { name: "Chat options" }).first().click();
  await page.getByRole("menuitem", { name: option }).click();
}

const BENCHMARK = "Benchmark on my device";

async function openBenchmark(page) {
  await page.goto("/c/verify-0");
  await page.locator("form").getByRole("button", { name: /\(local\)/ }).click();
  await page.getByRole("menuitem", { name: BENCHMARK }).click();
}

async function startBenchmark(page, plays, shows) {
  await openBenchmark(page);
  await steerModel(page, "play", plays);
  await page.getByRole("button", { name: "Start" }).click();
  await page.getByRole("dialog").getByText(shows).waitFor();
}

const LOCAL = "Open your own model";
/** Named for the folder pickLocal() gives. */
const CHECK = "Check my-first-fruit-classifier";

async function openLocal(page) {
  await page.goto("/models");
  await ownModelButton(page).click();
  await page.getByRole("button", { name: "Continue without" }).waitFor();
}

/** `next` runs while the folder still exists: a save reads its files. */
async function pickLocal(page, files, shows, next) {
  await openLocal(page);
  await page.getByRole("button", { name: "Continue without" }).click();
  await withFolders({ "my-first-fruit-classifier": files }, async ({ "my-first-fruit-classifier": folder }) => {
    await pickFolder(page, folder);
    await page.getByRole("dialog").getByText(shows).waitFor();
    await next?.();
  });
}

/** How a user opens each dialog, by the dialog's title. `title, state` is one that looks different as it goes. */
const OPEN = {
  Providers: (page) => clickInSidebar(page, "Providers"),
  "Rename chat": (page) => chooseChatOption(page, "Rename"),
  "Delete chat": (page) => chooseChatOption(page, "Delete"),
  "Remove downloaded model": async (page) => {
    await page.goto("/models/downloaded");
    await page.getByRole("button", { name: /^Free / }).first().click();
  },
  "Search chats": (page) => clickInSidebar(page, "Search chats"),
  "Command palette": (page) => clickInSidebar(page, /^Command/),
  [`${LOCAL}, key`]: openLocal,
  [`${LOCAL}, problem`]: (page) => pickLocal(page, { "saved_model.pb": "x" }, "holds a TensorFlow model"),
  [`${LOCAL}, review`]: (page) => {
    const files = colourModelFiles();
    return pickLocal(page, { ...files, "onnx/model_fp16.onnx": files["onnx/model_quantized.onnx"] }, "Saves a copy of");
  },
  [`${LOCAL}, describe`]: async (page) => {
    await openLocal(page);
    await page.getByRole("button", { name: "Continue without" }).click();
    const buffer = Buffer.from(colourModelFiles()["onnx/model_quantized.onnx"]);
    await page.getByLabel("Single model file").setInputFiles({ name: "fruit.onnx", mimeType: "application/octet-stream", buffer });
    await page.getByLabel("Colour scaling").waitFor();
  },
  [CHECK]: async (page) => {
    await pickLocal(page, colourModelFiles(), "Saves a copy of", async () => {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByRole("button", { name: "Skip and open" }).waitFor();
    });
    const files = ["a", "b", "c", "d", "e"].map((name) => ({ name: `${name}.png`, mimeType: "image/png", buffer: plainPng(RED) }));
    await page.getByLabel("Example files").setInputFiles(files);
    await page.getByLabel("Expected answer 5").waitFor();
  },
  [`${BENCHMARK}, plan`]: openBenchmark,
  [`${BENCHMARK}, running`]: (page) => startBenchmark(page, "hangs", "Warming up"),
  [`${BENCHMARK}, result`]: (page) => startBenchmark(page, "works", "Median of 3 runs"),
  [`${BENCHMARK}, stopped`]: (page) => startBenchmark(page, "fails", "failed to call"),
};

/** The dialogs that look different as they go, one title per state. */
export const STATES = Object.keys(OPEN).filter((title) => [BENCHMARK, LOCAL, CHECK].some((name) => title.startsWith(name)));

/** Opens the dialog on that screen and returns what a user can't reach in it, as sentences. */
export async function cutOffIn({ page, evidence }, title, screen) {
  await page.setViewportSize(SCREENS[screen]);
  await OPEN[title](page);
  const dialog = page.getByRole("dialog", { name: title.split(", ")[0] });
  await dialog.waitFor();
  await settle(page);
  const label = `${title.toLowerCase().replaceAll(/\W+/g, "-")}-${screen}`;
  await evidence.screenshot(label);
  const { targets, problems } = await outOfReach(dialog);
  if (!targets) throw new Error(`the ${title} dialog has no text or controls, so nothing was checked`);
  evidence.note(label, `${targets} targets, ${problems.length} cut off`);
  const { width, height } = SCREENS[screen];
  return problems.map((problem) => `${title} at ${width}x${height}: ${problem}`);
}

/** Fails if a user of a phone can't reach everything in the dialog that is open. Leaves the page at the size it had. */
export async function fitsPhones({ page, evidence }, label) {
  const before = page.viewportSize();
  await evidence.screenshot(label);
  const cutOff = [];
  for (const [screen, size] of Object.entries(SCREENS)) {
    await page.setViewportSize(size);
    await settle(page);
    await evidence.screenshot(`${label}-${screen}`);
    const { targets, problems } = await outOfReach(page.getByRole("dialog"));
    if (!targets) throw new Error(`the ${label} dialog has no text or controls, so nothing was checked`);
    cutOff.push(...problems.map((problem) => `${label} at ${size.width}x${size.height}: ${problem}`));
  }
  await page.setViewportSize(before);
  if (cutOff.length > 0) throw new Error(cutOff.join("\n"));
}
