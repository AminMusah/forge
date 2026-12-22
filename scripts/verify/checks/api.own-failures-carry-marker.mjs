import assert from "node:assert/strict";

import { importApp } from "../harness.mjs";

export const id = "api.own-failures-carry-marker";
export const feature = "api";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["6b85c110e437f2a32f0a95465642b7927a762022"];
export const files = ["app/api/**", "lib/provider-route.ts", "lib/forge-error.ts", "lib/api/**"];
export const asserts =
  "Every failure a Forge route answers to a bad request carries the {forge: 1, code} marker, so the client can tell it from an edge rejection";

const ROUTES = ["/api/codegen", "/api/chat", "/api/chat-byo", "/api/chat-provider", "/api/codegen-provider", "/api/token", "/api/runs"];
const BAD_BODIES = { "not JSON": "{not json", "empty object": "{}", "wrong types": JSON.stringify({ task: 7, token: 7, baseURL: 7, messages: "x" }) };

export async function run({ page, evidence }) {
  const { ForgeError } = await importApp("lib/forge-error.ts");
  await page.goto("/");
  const requests = ROUTES.flatMap((route) => Object.entries(BAD_BODIES).map(([kind, body]) => ({ route, kind, body })));
  const answers = await page.evaluate(
    (requests) =>
      Promise.all(
        requests.map(async ({ route, kind, body }) => {
          const res = await fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body });
          const text = await res.text();
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          return { route, kind, status: res.status, json, text: text.slice(0, 200) };
        })
      ),
    requests
  );

  const unmarked = [];
  for (const answer of answers) {
    assert.ok(answer.status >= 400, `${answer.route} accepted a request with ${answer.kind}: HTTP ${answer.status}`);
    const failure = ForgeError.fromWire(answer.json, answer.status);
    evidence.note(`${answer.route} (${answer.kind})`, `${answer.status} ${failure.code} ${answer.text}`);
    if (failure.code === "edge-rejected") unmarked.push(`${answer.route} (${answer.kind}) HTTP ${answer.status}: ${answer.text}`);
  }
  assert.deepEqual(unmarked, [], `these failures from our own routes read as edge rejections, because they lack {forge: 1, code}`);
}
