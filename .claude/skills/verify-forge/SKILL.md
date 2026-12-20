---
name: verify-forge
description: Launch Forge (the Next.js model playground in this repo), drive it in a real Chrome with playwright-core, and prove a change with evidence. Use before claiming a UI, API, store or worker change works, when asked to verify or screenshot Forge, or to add or prove a regression check under scripts/verify/checks/.
---

# Verify Forge

Forge's user surface is a web app: the landing gallery (`/`), model search (`/models`), downloaded models (`/models/downloaded`), chats and playgrounds (`/c/<id>`) and shared playgrounds (`/p`). Verification drives it in Chrome with `playwright-core` through check modules in `scripts/verify/checks/`. Every phase below is a script. Run them from the repo root.

## Rules

- Never use port 3000 and never stop a process you did not launch. The maintainer's own `next dev` runs on 3000. The harness picks free ports from 3100.
- Run the phases in order when anything looks off: doctor, launch, drive, evidence, cleanup.
- Paste the summary table that `run.mjs` prints into your reply, and name every layer it lists under `not run`.
- A check that fails is a finding. Do not weaken the check to make it pass.

## Doctor

```sh
node scripts/verify/doctor.mjs        # pnpm verify:doctor
```

Read-only. It checks Node (22.13 or newer), the pinned pnpm, playwright-core, system Chrome, the bundled chromium, a WebGPU adapter (it calls `navigator.gpu.requestAdapter()` on an http://localhost page with `--enable-unsafe-webgpu`), a free port from 3100, a stale production build, recorded servers, leftover proof worktrees and the Hugging Face Hub. Each `FAIL` or `warn` row prints its fix. Exit 1 means a `FAIL` row.

## Launch

```sh
node scripts/verify/launch.mjs --mode hosted   # next build (only when stale) + next start
node scripts/verify/launch.mjs --mode local    # next dev
node scripts/verify/launch.mjs --mode hosted --port 3105
```

- `hosted` is the production policy. It rebuilds when any source file is newer than `.next/BUILD_ID`. Checks open it at `http://forge.test:<port>`, which Chrome maps to 127.0.0.1 (`--host-resolver-rules`) and treats as a secure context. The page origin is not loopback, as on a real deploy. From a shell, use `http://127.0.0.1:<port>`.
- `local` is `next dev`, opened at `http://localhost:<port>`. It runs StrictMode double effects and the local-endpoint policy.
- Ready means `GET /` answered 200. Launch records `{pid, port, mode, sha}` in `.verify/run/server-<mode>.json` and the log in `.verify/run/server-<mode>.log`.
- You do not need to launch first. `run.mjs` reuses a recorded server, or launches the modes it needs and stops them at the end.
- Hosted checks do not need `.env`. Never print its values.

## Drive

```sh
node scripts/verify/run.mjs                         # every ci-layer check   (pnpm verify)
node scripts/verify/run.mjs home.gallery-is-curated # by id
node scripts/verify/run.mjs --feature home          # by feature
node scripts/verify/run.mjs --changed               # checks whose files you touched (vs the merge base with origin/main)
node scripts/verify/run.mjs --gpu                   # add the gpu layer: system Chrome, WebGPU, warm profile
node scripts/verify/run.mjs --headed --keep         # watch it; leave servers up for another run
```

- Layers: `ci` runs anywhere, CI included (bundled chromium, no GPU). `gpu` runs only with `--gpu` on a machine whose doctor reports an adapter. It uses the persistent profile `.verify/chrome-profile`, so model weights stay cached between runs.
- Local runs use system Chrome. CI, or `--browser bundled`, uses chromium from `pnpm exec playwright-core install chromium`.
- Exit 1 when a gating check fails or errors, or the harness breaks.

## Evidence

Each run writes `.verify/runs/<iso>/`:

- `report.json` holds the commit sha, a dirty flag, the browser, the servers, and for each check and mode: `status` (`pass`, `fail` for an assertion, `error` for anything else), ms, notes, screenshots and every console message.
- `*.png` screenshots. A failing check also gets `<id>.<mode>.failure.png`.
- `server-<mode>.log` holds the server output for the run.

Proof standards: drive the user path (roles and visible text, never test ids or internal setters). Capture the action and the resulting state. Stub only at a production boundary such as the Hub, a model provider or Vercel's edge.

## Cleanup

```sh
node scripts/verify/cleanup.mjs            # pnpm verify:cleanup
node scripts/verify/cleanup.mjs --fresh    # also delete .verify/chrome-profile (cold model cache)
```

It kills only the PIDs that launch recorded, and their child processes. It removes the proof worktrees and keeps `.verify/runs/`. Run it after every failed attempt so no server holds a port.

## Add a check

Create `scripts/verify/checks/<id>.mjs`. The file name is the id.

```js
import assert from "node:assert/strict";

export const id = "models.size-is-real";
export const feature = "models";                 // groups checks in the map below
export const layer = "ci";                       // "ci" | "gpu"
export const mode = "hosted";                    // "hosted" | "local" | "both"
export const guards = ["<full sha of the fix>"]; // past fixes this check must catch; [] if none
export const files = ["lib/hf-search.ts", "app/models/**"]; // globs that select it for --changed
export const asserts = "One line: what a user would observe";
// optional: export const gating = false;  export const timeoutMs = 300_000;

export async function run({ page, context, baseURL, mode, console, evidence, stub, fakeOpenAI }) {
  await page.goto("/models");                    // relative to baseURL
  await evidence.screenshot("results");
  evidence.note("rows", 12);
  assert.ok(true, "say what the user sees");     // an AssertionError is a fail; any other throw is an error
}
```

- `page` and `context`: a fresh playwright context per check and mode. A gpu check gets a persistent context on the warm profile `.verify/chrome-profile`.
- `console`: every console message and page error so far, as `{type, text, url}`.
- `stub(urlOrRegExp, handler)`: `context.route`. `handler` is a route function or a `route.fulfill` object.
- `fakeOpenAI({ tokens, delayMs })`: starts an OpenAI-compatible SSE server with open CORS and returns `{ baseURL, requests, close }`. Each request records `aborted`. It closes when the check ends.
- Old commits must be able to run the check, so select by role and text.

Then regenerate the map, and prove the check if it has guards.

## Prove a check

```sh
node scripts/verify/prove.mjs home.gallery-is-curated   # pnpm verify:prove <id>
```

For each sha in `guards`, prove checks out `<sha>^` in a worktree under the OS temp dir, copies the current `scripts/verify/` in, installs offline from that commit's lockfile, and expects the check to FAIL. Then it expects a PASS on this checkout. It records the result in the committed ledger `scripts/verify/proofs.json` with a hash of the check module, and prints a line for the commit body. Commit the check first so the ledger names a clean HEAD.

CI runs `node scripts/verify/prove.mjs --check`. It fails when a guarded check has no proof or changed since its proof. Re-run prove for that check and commit `proofs.json`.

## Feature map

CI runs `node scripts/verify/run.mjs --map --check`, which fails when this table is stale. Regenerate it with `node scripts/verify/run.mjs --map --write`.

<!-- feature-map:start -->
<!-- Generated by `node scripts/verify/run.mjs --map --write` from scripts/verify/checks/*.mjs. Do not edit by hand. -->

| Feature | Check | Layer / mode | Asserts | Guards | Files it covers |
|---|---|---|---|---|---|
| app | `app.no-hydration-errors` | ci / both | Every route loads with zero console errors, page errors or hydration warnings, under next start and next dev | none | `app/**`, `components/**`, `hooks/**`, `lib/**`, `next.config.ts`, `package.json` |
| home | `home.gallery-is-curated` | ci / hosted | A Hub model the user opened earlier (in a v1 persisted store) never shows in the landing gallery; the cards match a fresh profile's curated set | 9d57107 | `app/page.tsx`, `app/layout.tsx`, `components/chat/chat-placeholder.tsx`, `components/hydration-gate.tsx`, `hooks/use-model-store.ts`, `lib/models.ts` |

Run one feature with `node scripts/verify/run.mjs --feature <feature>`. Features: `app`, `home`.
<!-- feature-map:end -->

## Gotchas

- `next dev` holds a lock per checkout. If local launch fails because another `next dev` runs in the same checkout, use a separate worktree. Do not stop the other server.
- The landing gallery and stores rehydrate from localStorage in a mount effect. Wait for the network to settle and for two reads to agree before you assert on store-driven UI.
- Hosted pages load from `forge.test`, so `localhost`-only behaviour (Ollama, local endpoints) is absent there by design. Use `local` mode for it.
- The gpu layer is not run in CI. Say so when you report.
