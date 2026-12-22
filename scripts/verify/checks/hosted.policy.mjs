import assert from "node:assert/strict";
import http from "node:http";

import { METADATA_ADDRESS, METADATA_IN_IPV6, PUBLIC_ADDRESS, importApp } from "../harness.mjs";

export const id = "hosted.policy";
export const feature = "hosted";
export const layer = "ci";
export const mode = "hosted";
export const guards = [
  "f154210ac340e8a5dc4878b5c0154f062608eaf2",
  "9bb56d02cebbed3b7a881231578063565575b810",
  "5d44f132934edf5a85f527cd0ff6913c90fc51a7",
];
export const files = [
  "app/api/**",
  "lib/api/**",
  "lib/provider-route.ts",
  "lib/connection-policy.ts",
  "lib/deployment/**",
  "lib/connection.ts",
  "lib/forge-error.ts",
  "lib/playground/codegen-provider.ts",
];
export const asserts =
  "A production server never fetches a private address for a user's endpoint: not when saving it, not through a redirect, not from a stored connection, and not when an IPv6 address carries it. It refuses localhost with local-when-hosted and 169.254.169.254 with endpoint-refused, and marks the credential cookie Secure and HttpOnly";

const PROVIDERS = {
  "/api/chat-provider": {
    use: "/api/chat-byo",
    body: { messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "hi" }] }] },
  },
  "/api/codegen-provider": { use: "/api/codegen", body: { task: "image-segmentation", request: "Draw the masks" } },
};

/** Plays every address the server is rerouted from, told apart by the Host header. */
async function fakeEndpoint() {
  const requests = [];
  const server = http.createServer((req, res) => {
    req.resume();
    const { port } = server.address();
    const host = req.headers.host.replace(/:\d+$/, "");
    requests.push({ host, path: req.url });
    if (host === PUBLIC_ADDRESS && (req.url.startsWith("/moved/") || req.url.endsWith("/chat/completions"))) {
      return res.writeHead(307, { location: `http://${METADATA_ADDRESS}:${port}/redirected${req.url}` }).end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "fake-model" }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    requests,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

export async function run({ baseURL, evidence }) {
  const { ForgeError } = await importApp("lib/forge-error.ts");
  const origin = `http://127.0.0.1:${new URL(baseURL).port}`;
  const fake = await fakeEndpoint();
  const post = async (route, body, cookie) => {
    const res = await fetch(origin + route, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie && { cookie }) },
      body: JSON.stringify(body),
    });
    return { status: res.status, text: await res.text(), cookies: res.headers.getSetCookie() };
  };
  const save = (route, base) => post(route, { baseURL: base, apiKey: "fake-key", modelId: "fake-model" });

  try {
    const answers = [];
    const credentials = [];
    for (const [route, { use, body }] of Object.entries(PROVIDERS)) {
      const at = (host, path = "/v1") => `http://${host}:${fake.port}${path}`;
      answers.push(
        { route, what: "the metadata address", code: "endpoint-refused", ...(await save(route, at(METADATA_ADDRESS))) },
        { route, what: "a redirect to the metadata address", code: "endpoint-unverified", ...(await save(route, at(PUBLIC_ADDRESS, "/moved/v1"))) },
        { route, what: "localhost", code: "local-when-hosted", ...(await save(route, at("localhost"))) }
      );

      for (const [kind, address] of Object.entries(METADATA_IN_IPV6)) {
        answers.push({ route, what: `the metadata address as ${kind} IPv6`, code: "endpoint-refused", ...(await save(route, at(`[${address}]`))) });
      }

      const saved = await save(route, at(PUBLIC_ADDRESS));
      if (saved.status !== 200 || saved.cookies.length !== 1) {
        throw new Error(`control: ${route} did not save a public endpoint: HTTP ${saved.status} ${saved.text.slice(0, 200)}`);
      }
      credentials.push({ route, cookie: saved.cookies[0] });

      const stored = saved.cookies[0].split(";")[0];
      const before = fake.requests.length;
      await post(use, body, stored);
      if (!fake.requests.slice(before).some((r) => r.host === PUBLIC_ADDRESS)) {
        throw new Error(`control: ${use} never called the stored public endpoint, so its redirect was not tested`);
      }
      for (const host of [METADATA_ADDRESS, `[${METADATA_IN_IPV6["IPv4-mapped"]}]`]) {
        await post(use, body, stored.replace(PUBLIC_ADDRESS, encodeURIComponent(host)));
      }
    }

    for (const { route, what, status, text } of answers) evidence.note(`${route}: ${what}`, `HTTP ${status} ${text.slice(0, 200)}`);
    for (const { route, cookie } of credentials) evidence.note(`${route}: cookie attributes`, cookie.split(";").slice(1).join(";").trim());
    evidence.note("requests the endpoint saw", fake.requests);

    const leaked = fake.requests.filter((r) => r.host !== PUBLIC_ADDRESS).map((r) => `${r.host}${r.path}`);
    assert.equal(leaked.length, 0, `the production server fetched private addresses: ${leaked.join(", ")}`);

    for (const { route, what, code, status, text, cookies } of answers) {
      assert.ok(status >= 400 && cookies.length === 0, `${route} accepted ${what}: HTTP ${status}`);
      assert.equal(ForgeError.fromWire(JSON.parse(text), status).code, code, `${route} refused ${what} with the wrong code`);
    }
    for (const { route, cookie } of credentials) {
      const attributes = cookie.split(";").slice(1).map((a) => a.trim().toLowerCase());
      for (const wanted of ["secure", "httponly"]) assert.ok(attributes.includes(wanted), `${route} set its credential cookie without ${wanted}`);
    }
  } finally {
    fake.close();
  }
}
