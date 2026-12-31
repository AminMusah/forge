/** Stands in for Hugging Face when a check signs in and publishes. No check may reach a real account. */

export const USERNAME = "verify-user";
/** Looked for in everything Forge's own server is sent. */
export const ACCESS_TOKEN = "hf_oauth_verify_secret";
export const REVISIONS = ["a", "b", "c"].map((letter) => letter.repeat(40));

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };

/**
 * `calls` lists what was asked, in order. `repos` holds each repo by name:
 * `{ visibility, files, revision }`. `holdCommits()` keeps uploads waiting until
 * the function it returns is called, `refuseSignIn` answers the next sign-in with "no".
 */
export async function fakeHub(stub) {
  const calls = [];
  const repos = new Map();
  const hub = { calls, repos, refuseSignIn: false, held: null };
  let commits = 0;

  hub.holdCommits = () => {
    let release;
    hub.held = new Promise((resolve) => (release = resolve));
    return () => {
      hub.held = null;
      release();
    };
  };

  const json = (route, status, body) => route.fulfill({ status, json: body, headers: CORS });

  await stub(/^https:\/\/huggingface\.co\/(oauth|api\/repos|api\/models\/verify-user)\//, async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const method = request.method();
    if (method === "OPTIONS") return route.fulfill({ status: 200, headers: CORS });
    const signedIn = request.headers().authorization === `Bearer ${ACCESS_TOKEN}`;
    calls.push(`${method} ${pathname}`);

    if (pathname === "/oauth/authorize") {
      const back = new URL(searchParams.get("redirect_uri"));
      hub.scope = searchParams.get("scope");
      back.searchParams.set("state", searchParams.get("state"));
      if (hub.refuseSignIn) back.searchParams.set("error", "access_denied");
      else back.searchParams.set("code", "verify-code");
      hub.refuseSignIn = false;
      // A real redirect from a stubbed page isn't followed, so the page sends itself.
      return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(back.href)})</script>` });
    }
    if (pathname === "/oauth/token") {
      const form = new URLSearchParams(request.postData());
      const ok = form.get("code") === "verify-code" && form.get("code_verifier")?.length >= 43;
      return ok ? json(route, 200, { access_token: ACCESS_TOKEN, expires_in: 28_800, token_type: "bearer" }) : json(route, 400, { error: "invalid_grant" });
    }
    if (!signedIn) return json(route, 401, { error: "Invalid credentials" });
    if (pathname === "/oauth/userinfo") return json(route, 200, { preferred_username: USERNAME });

    if (pathname === "/api/repos/create") {
      const { name, organization, visibility } = request.postDataJSON();
      const repo = `${organization}/${name}`;
      if (repos.has(repo)) return json(route, 409, { error: "You already created this model repo" });
      repos.set(repo, { visibility, files: {}, revision: null });
      return json(route, 200, { url: `https://huggingface.co/${repo}`, id: repo });
    }
    if (pathname === "/api/repos/delete") {
      const { name, organization } = request.postDataJSON();
      repos.delete(`${organization}/${name}`);
      return json(route, 200, {});
    }

    const [, repo, action] = pathname.match(/^\/api\/models\/([^/]+\/[^/]+)\/(\w+)/) ?? [];
    const target = repos.get(repo);
    if (!target) return json(route, 404, { error: "Repository not found" });
    if (action === "preupload") return json(route, 200, { files: request.postDataJSON().files.map(({ path }) => ({ path, uploadMode: "regular" })) });
    if (action === "commit") {
      await hub.held;
      for (const line of request.postData().trim().split("\n")) {
        const { key, value } = JSON.parse(line);
        if (key === "file") target.files[value.path] = Buffer.from(value.content, value.encoding);
        if (key === "deletedFile") delete target.files[value.path];
      }
      target.revision = REVISIONS[commits++];
      return json(route, 200, { success: true, commitOid: target.revision, commitUrl: "https://huggingface.co/", hookOutput: "" }).catch(() => {});
    }
    if (action === "settings") {
      target.visibility = request.postDataJSON().visibility;
      return json(route, 200, {});
    }
    return json(route, 404, { error: "Not in the fake" });
  });
  return hub;
}
