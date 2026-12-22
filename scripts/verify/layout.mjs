/** Resolves once web fonts have loaded and every animation that ends has ended, so boxes and screenshots hold still. */
export async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const ending = document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime));
    await Promise.allSettled(ending.map((a) => a.finished));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

/** The landing cards say "Needs WebGPU" without an adapter, and only some machines have one. */
export async function pretendWebGPU(context) {
  await context.addInitScript(() => {
    const adapter = { features: new Set(), limits: {}, info: {}, requestDevice: () => new Promise(() => {}) };
    Object.defineProperty(Navigator.prototype, "gpu", {
      configurable: true,
      get: () => ({ requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" }),
    });
  });
}

/** Stores state as a returning user's browser holds it, and one file per model in the download cache. */
export async function seedBrowser(page, { chats, downloads = [] }) {
  await page.goto("/");
  await page.evaluate(
    async ({ chats, downloads }) => {
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
      const cache = await caches.open("transformers-cache");
      for (const { modelId, bytes } of downloads) {
        await cache.put(
          `https://huggingface.co/${modelId}/resolve/main/onnx/model_q4.onnx`,
          new Response("weights", { headers: { "content-length": String(bytes) } })
        );
      }
    },
    { chats, downloads }
  );
}

/**
 * What a user can't bring on screen inside an open dialog: controls and text whose
 * top, bottom or side stays cut off after scrolling everything they can scroll.
 * overflow:hidden boxes are put back to the top first, since only a script or a
 * focus change could have moved them.
 */
export function outOfReach(dialog) {
  return dialog.evaluate((root) => {
    const SLACK = 1;
    const CONTROLS = "a, button, input, select, textarea";
    const hasText = (el) => [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
    const targets = [...root.querySelectorAll("*")].filter(
      (el) => (el.matches(CONTROLS) || hasText(el)) && el.checkVisibility() && !el.closest(".sr-only, option, datalist, svg")
    );
    const nameOf = (el) =>
      `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.innerText || el.placeholder || el.value || "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    const clipsOf = (el) => {
      const clips = [];
      for (let box = el.parentElement; box && root.contains(box); box = box.parentElement) {
        const { overflowY } = getComputedStyle(box);
        if (overflowY !== "visible") clips.push({ box, scrolls: overflowY === "auto" || overflowY === "scroll" });
      }
      return clips;
    };

    const problems = [];
    for (const el of targets) {
      const clips = clipsOf(el);
      for (const edge of ["top", "bottom"]) {
        for (const { box, scrolls } of clips) {
          if (!scrolls) box.scrollTop = 0;
          else box.scrollTop += el.getBoundingClientRect()[edge] - (box.getBoundingClientRect().top + box.clientHeight / 2);
        }
        const rect = el.getBoundingClientRect();
        const limits = [
          { name: "the screen", top: 0, bottom: innerHeight, left: 0, right: innerWidth },
          ...clips.map(({ box }) => {
            const { top, left } = box.getBoundingClientRect();
            const y = top + box.clientTop;
            const x = left + box.clientLeft;
            return { name: "its scroll or clip box", top: y, bottom: y + box.clientHeight, left: x, right: x + box.clientWidth };
          }),
        ];
        const cut = limits.find((l) => rect[edge] < l.top - SLACK || rect[edge] > l.bottom + SLACK || rect.left < l.left - SLACK || rect.right > l.right + SLACK);
        if (!cut) continue;
        const px = Math.round(Math.max(cut.top - rect[edge], rect[edge] - cut.bottom, cut.left - rect.left, rect.right - cut.right));
        problems.push(`${nameOf(el)}: its ${edge} edge stays ${px}px outside ${cut.name}`);
        break;
      }
    }
    return { targets: targets.length, problems };
  });
}
