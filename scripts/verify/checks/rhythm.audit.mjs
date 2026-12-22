import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";
import { stubHubSearch } from "../hub-search.mjs";
import { pretendWebGPU, seedBrowser, settle } from "../layout.mjs";
import { curatedPlaygroundModels, playgroundChat } from "../playground.mjs";
import { SCALE, appSpacing, classLiterals, groupSpacing, measureSpacing, onScale } from "../rhythm.mjs";

export const id = "rhythm.audit";
export const feature = "layout";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["de05c3c7af1a17cc52b26d68ac7a043540a71d84"];
export const files = ["app/**", "components/**", "scripts/verify/rhythm.mjs", "scripts/verify/layout.mjs", "scripts/verify/hub-search.mjs", "scripts/verify/playground.mjs"];
export const asserts = `On the landing page, model search, downloaded models, a chat, a playground and a share link, at 1280 and 390 px, every vertical margin, padding and row gap above 4 px that Forge sets is on the spacing scale (${SCALE.join(", ")} px)`;
export const timeoutMs = 300_000;

const WIDTHS = [1280, 390];

const REPLY = `Two of them fit.

# Smallest first

A paragraph before a list.

- SegFormer, 4 MB
- MODNet, 25 MB

## By speed

1. SegFormer
2. MODNet

### In code

\`\`\`js
const masks = await forge.run({ image });
\`\`\`

> Measured on one machine.

---

| Model | Size |
|---|---|
| SegFormer | 4 MB |`;

const turn = (n, reply, extra) => [
  { id: `verify-q${n}`, role: "user", content: `Question ${n}`, ...extra },
  { id: `verify-a${n}`, role: "assistant", content: reply, ...(n === 1 && { reasoning: "Compare the download sizes." }) },
];

export async function run({ page, context, stub, evidence }) {
  const { defaultModels } = await importApp("lib/models.ts");
  const browserModels = defaultModels.filter((m) => m.runtime === "browser");
  const [{ model: playgroundModel }] = await curatedPlaygroundModels();
  const playground = playgroundChat(playgroundModel);
  const [request, version] = playground.messages;
  const chat = {
    id: "verify-chat",
    title: "Verify chat",
    updatedAt: "2026-01-01",
    modelId: browserModels.find((m) => m.task === "text-generation").id,
    messages: [...turn(1, REPLY), ...turn(2, "One line.", { file: { name: "notes.md", text: "SegFormer notes" } }), ...turn(3, "Another line.")],
  };

  await pretendWebGPU(context);
  await stubHubSearch(stub);
  await seedBrowser(page, {
    chats: [chat, { ...playground, messages: [request, version, { ...request, id: "verify-change", content: "Make it red" }, { ...version, id: "verify-version-2" }] }],
    downloads: browserModels.slice(0, 3).map(({ id: modelId }, i) => ({ modelId, bytes: (3 - i) * 100_000_000 })),
  });

  // Sizing the search rows puts them in the download cache, so the search page comes after the page that lists it.
  const views = {
    home: { url: "/", ready: page.getByText(/ download$/).first() },
    downloaded: { url: "/models/downloaded", ready: page.getByRole("button", { name: /^Free / }).nth(2) },
    models: { url: "/models", ready: page.locator('li button:enabled:has-text("Download")').first() },
    chat: { url: `/c/${chat.id}`, ready: page.getByRole("button", { name: "Copy code" }) },
    playground: { url: `/c/${playground.id}`, ready: page.locator('iframe[title="Generated playground"]') },
    share: { url: "/p?task=object-detection&model=Xenova/detr-resnet-50", ready: page.getByText("This share link is broken or incomplete.") },
  };

  const literals = classLiterals();
  const spacings = [];
  for (const [name, { url, ready }] of Object.entries(views)) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url);
      await ready.waitFor({ timeout: 60_000 });
      await settle(page);
      const view = `${name}@${width}`;
      await evidence.screenshot(view.replace("@", "-"));
      const found = appSpacing(await measureSpacing(page), literals).map((spacing) => ({ ...spacing, view }));
      if (!found.length) throw new Error(`${view} has no vertical spacing of ours at all, so the audit read the wrong thing`);
      spacings.push(...found);
    }
  }

  const groups = groupSpacing(spacings);
  const offScale = groups.filter((g) => !onScale(g.px));
  const values = Object.groupBy(groups, (g) => g.px);
  evidence.note("values", Object.fromEntries(Object.entries(values).map(([px, of]) => [px, { places: of.length, elements: of.reduce((n, g) => n + g.elements, 0), onScale: onScale(Number(px)) }])));
  evidence.note("offScale", offScale);
  evidence.note("spacing", groups);

  const lines = offScale.map((g) => `${g.at} ${g.utility} = ${g.px}px (${g.properties.join(", ")}) on ${g.elements} <${g.element}> in ${g.views.join(", ")}; first: ${g.example}`);
  assert.equal(offScale.length, 0, `${offScale.length} places set vertical spacing off the scale (${SCALE.join(", ")} px):\n${lines.join("\n")}`);
}
