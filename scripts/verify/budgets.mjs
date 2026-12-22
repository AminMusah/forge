import http from "node:http";

/** The chat title in the sidebar and the search dialog, which streaming must not touch. */
export const STREAM_CHAT = { id: "verify-stream", title: "Verify stream", updatedAt: "2026-01-01", modelId: "byo-chat:fake-model", messages: [] };

/** Fewer renders of the reply than this and the stream arrived in lumps, so a low count elsewhere proves nothing. */
const MIN_REPLY_RENDERS = 20;

export async function seedChats(context, chats) {
  await context.addInitScript((chats) => {
    if (window.top !== window || sessionStorage.getItem("verify-seeded")) return;
    sessionStorage.setItem("verify-seeded", "1");
    localStorage.setItem("forge-chats", JSON.stringify({ state: { chats }, version: 1 }));
  }, chats);
}

/** Saves the endpoint as the user's chat provider in the Providers dialog. */
export async function saveChatProvider(page, baseURL) {
  await page.goto("/");
  await page.getByRole("button", { name: "Providers" }).first().click();
  const section = page.getByRole("dialog").locator("section").filter({ has: page.getByRole("heading", { name: "Chat provider" }) });
  await section.locator("input").nth(0).fill(baseURL);
  await section.locator("input").nth(1).fill("fake-model");
  await section.getByRole("button", { name: "Save" }).click();
  await page.getByText(/saved/i).first().waitFor({ timeout: 60_000 });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
}

/** Opens a chat from the sidebar, without a full load. */
export async function openFromSidebar(page, chat) {
  const link = page.getByRole("link", { name: chat.title });
  if (!(await link.isVisible())) await page.getByRole("button", { name: "Chats", exact: true }).click();
  await link.click();
  await page.waitForURL(`**/c/${chat.id}`, { timeout: 120_000 });
}

/** The page beside the sidebar. The layout has no main landmark, so it is found as the last thing under the bar above it. */
export const content = (page) => page.locator("header ~ div:last-child");

export async function send(page, text) {
  await page.locator("textarea").fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

/**
 * Counts renders through the hook React calls for DevTools on every commit, in
 * development and production builds alike. Call before the first navigation.
 */
export async function installRenderCounter(context) {
  await context.addInitScript(() => {
    if (window.top !== window) return;
    const PERFORMED_WORK = 1;
    // Function, class, forwardRef and simple memo components, by React's fiber tag.
    const COMPONENTS = new Set([0, 1, 11, 15]);
    const regions = new Map();
    const nameOf = (fiber) => {
      const type = fiber.type?.render ?? fiber.type?.type ?? fiber.type;
      return type?.displayName ?? type?.name ?? "anonymous";
    };

    // A subtree React skipped keeps the child pointer of the previous commit, so
    // only fibers this commit went through are visited and their flags are fresh.
    const visit = (root, rendered) => {
      const stack = [[root, null]];
      while (stack.length) {
        const [fiber, outer] = stack.pop();
        let region = outer;
        for (const [name, { element }] of regions) if (fiber.stateNode === element) region = name;
        if (region && COMPONENTS.has(fiber.tag) && fiber.flags & PERFORMED_WORK) {
          if (!rendered.has(region)) rendered.set(region, new Set());
          rendered.get(region).add(nameOf(fiber));
        }
        if (fiber.child && fiber.child !== fiber.alternate?.child) {
          for (let child = fiber.child; child; child = child.sibling) stack.push([child, region]);
        }
      }
    };

    const renderers = new Map();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      renderers,
      supportsFiber: true,
      checkDCE() {},
      inject(renderer) {
        renderers.set(renderers.size + 1, renderer);
        return renderers.size;
      },
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot(_id, root) {
        if (!regions.size) return;
        const rendered = new Map();
        visit(root.current, rendered);
        for (const [name, components] of rendered) {
          const region = regions.get(name);
          region.renders++;
          for (const component of components) region.components[component] = (region.components[component] ?? 0) + 1;
        }
      },
    };

    window.__verifyWatch = (name, element) => {
      const region = { element, renders: 0, mutations: 0, components: {} };
      new MutationObserver(() => region.mutations++).observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
      regions.set(name, region);
    };
    window.__verifyCounts = () =>
      Object.fromEntries([...regions].map(([name, { element, ...counts }]) => [name, { ...counts, attached: element.isConnected }]));
  });
}

/**
 * Streams `count` tokens into the open chat while watching the regions, each a
 * locator for one element. `renders` counts commits that ran a component inside
 * the region, `mutations` counts batches of DOM changes in it. Tokens are held
 * until the regions are being watched, so the counts don't depend on timing.
 */
export async function countWhileStreaming(page, { regions, release, last }) {
  const reply = content(page);
  for (const [name, locator] of Object.entries({ ...regions, reply })) {
    const element = await locator.elementHandle();
    await page.evaluate(([name, element]) => window.__verifyWatch(name, element), [name, element]);
  }
  release();
  await reply.getByText(last).waitFor({ timeout: 120_000 });
  const counts = await page.evaluate(() => window.__verifyCounts());
  if (counts.reply.renders < MIN_REPLY_RENDERS) {
    throw new Error(`the reply rendered only ${counts.reply.renders} times while it streamed, so the other counts prove nothing`);
  }
  for (const [name, { attached }] of Object.entries(counts)) {
    if (!attached) throw new Error(`the ${name} element was replaced while the reply streamed, so its counts are not its own`);
  }
  return counts;
}

export function gate() {
  let release;
  const opened = new Promise((resolve) => (release = resolve));
  return { opened, release };
}

/** Plays Forge's own /api/chat: a UI message stream of `tokens`, holding all but the first until `opened`. `requests` has each body. */
export async function fakeChatRoute(stub, { tokens, delayMs, opened }) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-vercel-ai-ui-message-stream": "v1" });
    const event = (body) => res.write(`data: ${JSON.stringify(body)}\n\n`);
    event({ type: "start" });
    event({ type: "text-start", id: "0" });
    for (const delta of tokens) {
      event({ type: "text-delta", id: "0", delta });
      await opened;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    event({ type: "text-end", id: "0" });
    event({ type: "finish" });
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  // A redirected request streams; a fulfilled one would arrive whole.
  await stub("**/api/chat", (route) => route.continue({ url: `http://127.0.0.1:${server.address().port}/` }));
  return {
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
