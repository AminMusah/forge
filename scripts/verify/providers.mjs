/** The Providers dialog, opened from the sidebar. */
export async function openProviders(page) {
  await page.getByRole("button", { name: "Providers" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("heading", { name: "Codegen provider" }).waitFor();
  return dialog;
}

/** The preset names each connection section offers, by section title. */
export async function offeredPresets(dialog) {
  const offered = {};
  for (const title of ["Chat provider", "Codegen provider"]) {
    const labels = await providerSection(dialog, title).locator("select option").allInnerTexts();
    if (!labels.length) throw new Error(`${title} lists no presets at all, so what it leaves out means nothing`);
    offered[title] = labels.map((label) => label.trim());
  }
  return offered;
}

export function providerSection(dialog, title) {
  return dialog.locator("section").filter({ has: dialog.page().getByRole("heading", { name: title }) });
}

export const OLLAMA = /ollama/i;

/** The Downloaded page's section headings, once it has read this browser's cache. */
export async function downloadedSections(page, origin = "") {
  await page.goto(`${origin}/models/downloaded`);
  await page.getByText("No models downloaded to this browser yet.").waitFor();
  const headings = await page.getByRole("heading", { level: 2 }).allInnerTexts();
  if (!headings.some((heading) => heading.startsWith("Browser"))) throw new Error(`the Downloaded page's own section is missing: ${JSON.stringify(headings)}`);
  return headings;
}
