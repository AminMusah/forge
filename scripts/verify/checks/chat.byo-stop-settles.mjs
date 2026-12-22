import assert from "node:assert/strict";

export const id = "chat.byo-stop-settles";
export const feature = "chat";
export const layer = "ci";
export const mode = "local";
export const guards = [];
export const files = [
  "lib/local-chat-transport.ts",
  "lib/deployment/client.ts",
  "lib/conversation.ts",
  "hooks/use-conversation.ts",
  "components/chat/chat-input.tsx",
  "components/chat/chat-view.tsx",
  "components/modals/providers-modal.tsx",
];
export const asserts =
  "Pressing Stop mid-reply on the user's own local endpoint returns the composer to Send within 2 s, aborts the request to the endpoint and the reply stops growing";

const SETTLE_MS = 2_000;
const QUIET_MS = 3_000;

const reply = (page) => page.locator("body").innerText();

export async function run({ page, context, evidence, fakeOpenAI }) {
  const fake = await fakeOpenAI({ tokens: 400, delayMs: 50 });
  const chat = { id: "verify-byo", title: "Verify BYO", updatedAt: "2026-01-01", modelId: "byo-chat:fake-model", messages: [] };
  await context.addInitScript((chat) => {
    if (window.top === window && !sessionStorage.getItem("verify-seeded")) {
      sessionStorage.setItem("verify-seeded", "1");
      localStorage.setItem("forge-chats", JSON.stringify({ state: { chats: [chat] }, version: 1 }));
    }
  }, chat);

  await page.goto("/");
  await page.getByRole("button", { name: "Providers" }).first().click();
  const section = page.getByRole("dialog").locator("section").filter({ has: page.getByRole("heading", { name: "Chat provider" }) });
  const inputs = section.locator("input");
  await inputs.nth(0).fill(fake.baseURL);
  await inputs.nth(1).fill("fake-model");
  await section.getByRole("button", { name: "Save" }).click();
  await page.getByText(/saved/i).first().waitFor({ timeout: 20_000 });
  await page.keyboard.press("Escape");

  await page.goto(`/c/${chat.id}`);
  await page.locator("textarea").fill("Stream until I stop you.");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Stop generating" }).waitFor({ timeout: 10_000 });
  const deadline = Date.now() + 30_000;
  while (!fake.requests.some((r) => r.body?.stream) && Date.now() < deadline) await page.waitForTimeout(100);
  await page.waitForTimeout(1_000);

  await page.getByRole("button", { name: "Stop generating" }).click();
  const stoppedAt = Date.now();
  const settled = await page
    .getByRole("button", { name: "Send message" })
    .waitFor({ timeout: SETTLE_MS })
    .then(() => Date.now() - stoppedAt, () => null);
  const streamed = fake.requests.find((r) => r.url.endsWith("/chat/completions") && r.body?.stream);
  while (streamed && !streamed.aborted && Date.now() - stoppedAt < SETTLE_MS) await page.waitForTimeout(100);
  const before = await reply(page);
  await page.waitForTimeout(QUIET_MS);
  const after = await reply(page);
  await evidence.screenshot("stopped");
  evidence.note("ms to Send", settled);
  evidence.note("endpoint request aborted", streamed?.aborted ?? "no streaming request");
  evidence.note("reply at stop", before.slice(-80));

  assert.ok(streamed, "the chat never streamed from the local endpoint");
  assert.notEqual(settled, null, `the composer still offered Stop ${SETTLE_MS} ms after it was pressed`);
  assert.ok(streamed.aborted, "Stop did not abort the request to the endpoint, so it keeps generating");
  assert.equal(after, before, "the reply kept growing after Stop");
}
