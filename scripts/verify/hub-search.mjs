const HUB = "https://huggingface.co";
const RESULTS = 20;
const KEY_INTERVAL_MS = 100;
const CONFIG = {
  architectures: ["Qwen2ForCausalLM"],
  model_type: "qwen2",
  hidden_size: 64,
  num_attention_heads: 4,
  num_key_value_heads: 4,
  num_hidden_layers: 1,
  vocab_size: 32,
};
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-expose-headers": "content-range, content-length",
};

/**
 * Plays the Hub: any search finds 20 models named after the query, so no two
 * searches share a row, and every file of theirs exists. Records both kinds of request.
 */
export async function stubHubSearch(stub) {
  const searches = [];
  const files = [];
  await stub(`${HUB}/api/models?*`, (route) => {
    const query = new URL(route.request().url()).searchParams.get("search") ?? "";
    searches.push(query);
    const results = Array.from({ length: RESULTS }, (_, i) => ({
      id: `verify-fixtures/${query || "trending"}-${i}`,
      downloads: 1000 - i,
      likes: 10,
      pipeline_tag: "text-generation",
      tags: ["conversational", "onnx"],
      siblings: ["config.json", "onnx/model_q4.onnx"].map((rfilename) => ({ rfilename })),
      config: CONFIG,
    }));
    return route.fulfill({ json: results, headers: CORS });
  });
  await stub(/^https:\/\/huggingface\.co\/verify-fixtures\/[^/]+\/resolve\//, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const [, model, file] = /huggingface\.co\/(verify-fixtures\/[^/]+)\/resolve\/[^/]+\/([^?]+)/.exec(request.url());
    files.push({ model, file });
    const body = file.endsWith(".json") ? JSON.stringify(file === "config.json" ? CONFIG : {}) : "graph";
    if (request.headers().range) return route.fulfill({ status: 206, body: body[0], headers: { ...CORS, "content-range": `bytes 0-0/${body.length}` } });
    return route.fulfill({ status: 200, body, headers: { ...CORS, "content-length": String(body.length) } });
  });
  return {
    searches,
    files,
    reset() {
      searches.length = 0;
      files.length = 0;
    },
  };
}

/** Opens /models on the models that run in the browser, with the page's timers under the check's control. */
export async function openModelSearch(page) {
  await page.clock.install();
  await page.goto("/models");
  // Rows mean the page has hydrated, so a click on its menu is heard.
  await rowsFor(page, "trending").first().waitFor({ timeout: 120_000 });
  const server = page.getByRole("button", { name: "Server", exact: true });
  if (await server.isVisible()) {
    await server.click();
    await page.getByRole("menuitemradio", { name: "Browser" }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
  }
  await rowsFor(page, "trending").getByRole("button", { name: "Download" }).first().waitFor({ timeout: 60_000 });
  await page.waitForLoadState("networkidle");
}

/**
 * Types the query, one key every 100 ms of the page's own clock, so a slow
 * machine can't stretch the gap past the debounce. Returns the final rows once
 * they are listed and the Hub has been quiet for 2 s.
 */
export async function typeOnClock(page, query) {
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  await page.getByPlaceholder("Search models").click();
  for (const key of query) {
    await page.keyboard.press(key);
    await page.clock.runFor(KEY_INTERVAL_MS);
  }
  await page.clock.runFor(5_000);
  await page.clock.resume();
  const rows = rowsFor(page, query);
  await rows.first().waitFor({ timeout: 60_000 });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(2_000);
  return rows;
}

function rowsFor(page, query) {
  return page.getByRole("listitem").filter({ has: page.getByText(new RegExp(`^verify-fixtures/${query}-\\d+$`)) });
}
