---
name: verify-forge
description: Launch Forge (the Next.js model playground in this repo), drive it in a real Chrome with playwright-core, and prove a change with evidence. Use before claiming a UI, API, store or worker change works, when asked to verify or screenshot Forge, or to add or prove a regression check under scripts/verify/checks/.
---

# Verify Forge

Forge's user surface is a web app: the landing gallery (`/`), model search (`/models`), downloaded models (`/models/downloaded`), chats and playgrounds (`/c/<id>`) and shared playgrounds (`/p`). Verification drives it in Chrome with `playwright-core` through check modules in `scripts/verify/checks/`. Every phase below is a script. Run them from the repo root.

## Rules

- Never use port 3000 and never stop a process you did not launch. The maintainer's own `next dev` runs on 3000. The harness picks free ports from 3100. When someone else is verifying on the same machine, set `FORGE_VERIFY_FIRST_PORT=3200` to take the next hundred ports instead.
- Run the phases in order when anything looks off: doctor, launch, drive, evidence, cleanup.
- Paste the summary table that `run.mjs` prints into your reply, and name every layer it lists under `not run`.
- A check that fails is a finding. Do not weaken the check to make it pass.

## Doctor

```sh
node scripts/verify/doctor.mjs        # pnpm verify:doctor
```

Read-only. It checks Node (22.18 or newer, so checks can import `lib/*.ts`), the pinned pnpm, playwright-core, system Chrome, the bundled chromium, a WebGPU adapter (it calls `navigator.gpu.requestAdapter()` on an http://localhost page with `--enable-unsafe-webgpu`), a free port from 3100, a stale production build, recorded servers, leftover proof worktrees and the Hugging Face Hub. Each `FAIL` or `warn` row prints its fix. Exit 1 means a `FAIL` row.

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
node scripts/verify/run.mjs --layer gpu             # only the gpu layer
node scripts/verify/run.mjs --hub --changed         # only Hub-downloading checks, if your diff touches their files
node scripts/verify/run.mjs --layer catalog         # the catalog layer, in Node with no server or browser (pnpm verify:catalog)
node scripts/verify/run.mjs --headed --keep         # watch it; leave servers up for another run
```

- Layers: `ci` runs anywhere, CI included (bundled chromium, no GPU). `gpu` runs only when asked for (`--gpu`, `--layer gpu` or a gpu check's id) on a machine whose doctor reports an adapter. It uses the persistent profile `.verify/chrome-profile`, so model weights stay cached between runs. The cache is per origin, so a warm run needs the same port (the first free one from 3100). A cold run of `tasks.outputs-match-contract` downloads every curated playground model (about 650 MB) and can take tens of minutes; warm, it takes under a minute.
- `catalog` checks run in Node with transformers.js's `ModelRegistry` (`mode: "node"`, no page). They ask the Hub what each curated model really needs: its architecture is supported, its pipeline files exist, and the sizes Forge shows are within 10% of those files' total. Helpers live in `scripts/verify/catalog.mjs` (`curatedBrowserModels`, `realDownload`, `shownSizes`), and browser checks reuse them for the real numbers. A plain run skips the layer and says `not run: layer catalog`.
- Hub checks (`hub: true`) download models from the Hugging Face Hub. A plain run skips them and says so. They run when named, selected by `--hub`, by `--layer` or by `--changed`, and `retries` reruns them after an error (never after a failed assertion). CI runs them only when the diff touches their `files`.
- Local runs use system Chrome. CI, or `--browser bundled`, uses chromium from `pnpm exec playwright-core install chromium`.
- Exit 1 when a gating check fails or errors, or the harness breaks. Also when what you asked for did not run, printed as `NOT VERIFIED`: a check you named was left out, `--gpu` found no adapter, no check matches the options, or every selected check was skipped. `--changed` with no check covering your diff exits 0 and says that nothing ran.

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
export const layer = "ci";                       // "ci" | "gpu" | "catalog" (catalog takes mode "node")
export const mode = "hosted";                    // "hosted" | "local" | "both"
export const guards = ["<full sha of the fix>"]; // past fixes this check must catch; [] if none
export const files = ["lib/hf-search.ts", "app/models/**"]; // globs that select it for --changed
export const asserts = "One line: what a user would observe";
// optional: export const gating = false;  export const timeoutMs = 300_000;
//           export const hub = true;  export const retries = 3;   // downloads from the Hub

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
- `fakeOpenAI({ tokens, delayMs, gate })`: starts an OpenAI-compatible SSE server with open CORS and returns `{ baseURL, requests, close }`. With `gate`, a promise, it sends only the first token until that resolves. Each request records `aborted`. It closes when the check ends.
- Old commits must be able to run the check, so select by role and text.
- Playground checks use `scripts/verify/playground.mjs`: `seedPlaygrounds` stores one playground chat per model whose only version is a stand-in UI, `openPlayground` waits for its iframe, and `runInPlayground` calls the iframe's `window.forge.run` (the same call generated code makes) so the input crosses the bridge into the real worker. Check output with `checkShape(playgroundContract(task).shape, output)` (`lib/tasks.ts`, `lib/output-shape.ts`). The worker runs the same check on every run and rejects with `code: "output-contract"`, which `runInPlayground` returns. Inputs come from `scripts/verify/fixtures/` (see its README for sources).
- Worker-failure checks use `scripts/verify/trap.mjs`. `stubHubRepo(stub, id, files, { hold })` serves any files as a Hub repo and starts a held file's download only on `release(file)`, so a check can look at a download half way. `stubTrapRepo(stub)` serves one whose graph traps ONNX Runtime when it runs (a `WebAssembly.RuntimeError`, on any GPU, with no download). `seedTrapStores` stores it as a model the user opened, once, so what the app learns survives a reload, and `triggerTrap` runs it in its playground. A second model must load in the same tab after a client-side navigation: a full load starts a fresh worker.
- Chat checks on the on-device model use `scripts/verify/chat.mjs`. `openBrowserChat` opens an empty chat with the curated chat model and records each message's job in the worker (`tokenCount(page, { job })` counts its tokens, `jobEnded` says whether the worker is done with it), `send` and `stop` drive the composer, and `dictate` records and stops. The gpu browser's microphone is Chrome's fake capture device, which plays `fixtures/speech.wav` in a loop.
- Run records (`lib/browser-models/run-record.ts`) must never hold text. `run-record.test.mjs` fails for a new field that isn't a number, a boolean, a fixed list, or a capped pattern that refuses everyday text, and for a key missing from `ALLOWED_KEYS` in `scripts/verify/run-record.mjs`. `workerTraffic(page)` in `worker-traffic.mjs` returns each job's request and every answer, and `FakeWorker` (`fake-worker.mjs`) plays them back through the real client in Node.
- Benchmark checks use `scripts/verify/benchmark-server.mjs`. `standIns({ hub })` plays Convex and the Hub on one local server: Convex answers with the app's own functions, run in memory by `convex-test`, and `seen` keeps every request. `liveStore(context, url)` is the Convex deployment that pages subscribe to: it speaks the sync protocol over Playwright's `routeWebSocket`, `write(records)` updates open pages, and `state.failing`, `down()` and `up()` break it. `startBuild({ env, hubURL })` starts the production build on its own port with that environment. `http://localhost:<port>` is a secure context there, `forge.test` is not. `chatRun(fields)` and `playgroundRun(fields)` in `run-record.mjs` make plausible records. The harness starts its own servers with the store's variables empty, so no check writes to the store a developer's `.env.local` names.
- A standard run's work (`lib/benchmark/workloads.ts`, `public/benchmark/`) is frozen by hash in `standard-run.test.mjs`. New work needs a new tag. Records under one tag must stay comparable. `pretendStore(context)` makes a page act as if its server had a store, and the check answers `/api/runs` itself.
- `scripts/verify/stand-in-model.mjs` answers the jobs the app sends its model worker, so a `ci` check can chat with or benchmark an on-device model with no GPU and no download. `steerModel(page, "play", "fails" | "hangs")` changes how the next job goes, `hold` stops a reply after its first word until `release`, and `jobsSent(page)` counts jobs. It shows what the app does around a model, not that a model runs.
- Measure speed in a visible window (`headed: true`). A headless one hides what the page's own drawing costs: an animation over the blurred page halved decode speed and only a visible window showed it.
- A development build honours `?forge-device=wasm` on the page URL and runs models on WASM, so a `local`-mode check can run a model with no GPU. Production builds strip it.

- Budget checks (`perf.*`) assert counts, never times. `scripts/verify/budgets.mjs` counts renders through the hook React calls for DevTools: `installRenderCounter` before the first navigation, then `countWhileStreaming` returns, for each watched element, the commits that ran a component inside it (`renders`, with names in `components`) and the batches of DOM changes (`mutations`). It can't see a component above the element unless something inside rendered too, a store selector that ran without causing a render, or how long a render took. Counts come from `next dev`; StrictMode's second call of a component is not a second commit. It throws when the reply itself rendered fewer than 20 times, since a low count elsewhere would then prove nothing. `scripts/verify/hub-search.mjs` plays the Hub's search and types on the page's own clock, so a slow machine can't outrun the debounce.
- `openFromSidebar` opens a chat without a full load. `fakeChatRoute` plays `/api/chat` for a chat on a Hub model and records each request body.

- Endpoint-policy checks can't use a loopback fake: a hosted server refuses it. The hosted server's connections to `PUBLIC_ADDRESS` and `METADATA_ADDRESS` (`harness.mjs`) land on 127.0.0.1 at the same port (`reroute.mjs`), so one local HTTP server plays both and tells them apart by the `Host` header. The app still judges the address it was given.
- Checks on what Forge offers for local endpoints use `scripts/verify/providers.mjs` (`openProviders`, `offeredPresets`, `downloadedSections`).
- Layout checks use `scripts/verify/layout.mjs`: `seedBrowser` stores chats and downloaded models, `settle` waits for fonts and animations, and `outOfReach(dialog)` lists the controls and text a user can't scroll on screen. `scripts/verify/dialogs.mjs` opens each dialog the way a user does; add a new dialog to `OPEN` there and to `dialogs.content-reachable`, once for each state that can grow tall.
- `rhythm.audit` measures the vertical spacing of the rendered page (`scripts/verify/rhythm.mjs`) and names the class and line that set it. Its report is in the check's `notes` in `report.json`: `values` counts every distance in use, `offScale` lists what is off the scale, `spacing` lists it all. The scale is the `--spacing-*` tokens in `app/globals.css`; `rhythm.test.mjs` fails when the tokens, `SCALE` or the names `cn()` knows disagree. It skips what a part in `components/ui/` sets for itself, and it does not open dialogs or menus.

Then regenerate the map, and prove the check if it has guards.

## Prove a check

```sh
node scripts/verify/prove.mjs home.gallery-is-curated   # pnpm verify:prove <id>
```

For each sha in `guards`, prove checks out `<sha>^` in a worktree under the OS temp dir, copies the current `scripts/verify/` in, installs offline from that commit's lockfile, and expects the check to FAIL. The old app is judged by this checkout's contracts: `importApp("lib/...")` from `harness.mjs` imports TypeScript from this checkout (`FORGE_VERIFY_HARNESS_ROOT`), and gpu checks reuse this checkout's warm Chrome profile. Then it expects a PASS on this checkout. It records the result in the committed ledger `scripts/verify/proofs.json` with a hash of the check module, and prints a line for the commit body. Commit the check first so the ledger names a clean HEAD: uncommitted or new files make the entry say `+dirty`, except the ledger, the attestation and Markdown at the root. Prove several checks one after another in a checkout, never at once, because they share its servers and ledger.

CI runs `node scripts/verify/prove.mjs --check`. It fails when a guarded check has no proof or changed since its proof. Re-run prove for that check and commit `proofs.json`.

## Attest the gpu layer

```sh
node scripts/verify/attest.mjs           # pnpm verify:attest: runs every gpu check, writes attestation.json when the gating ones pass
node scripts/verify/attest.mjs --check   # pnpm check:attested: what CI runs
```

CI has no GPU, so a local GPU run vouches for the code instead. The committed `scripts/verify/attestation.json` records the transformers.js version, each curated browser model with the dtype its `LoadSpec` loads, and hashes of `lib/browser-models/worker.ts` and `lib/tasks.ts`, plus the adapter it ran on. `--check` fails when any of those changed since, and names what changed. Then run `attest.mjs` on a machine whose doctor reports an adapter, with the warm profile, and commit the file.

## Feature map

CI runs `node scripts/verify/run.mjs --map --check`, which fails when this table is stale. Regenerate it with `node scripts/verify/run.mjs --map --write`.

<!-- feature-map:start -->
<!-- Generated by `node scripts/verify/run.mjs --map --write` from scripts/verify/checks/*.mjs. Do not edit by hand. -->

| Feature | Check | Layer / mode | Asserts | Guards | Files it covers |
|---|---|---|---|---|---|
| api | `api.error-envelope` | ci / hosted | When a playground's codegen is refused by the edge (a 403 HTML page or a 403 {error:{message}}), the user reads a specific try-again message, never [object Object], a JSON parse error or a bare 'failed'; when our route says the free allowance is spent (402), the user gets the wall with its way out | c783e0e, 38f7b9e | `app/api/codegen/route.ts`, `lib/playground/codegen-client.ts`, `components/chat/playground-view.tsx`, `lib/forge-error.ts`, `lib/api/**` |
| api | `api.own-failures-carry-marker` | ci / hosted | Every failure a Forge route answers to a bad request carries the {forge: 1, code} marker, so the client can tell it from an edge rejection | 6b85c11 | `app/api/**`, `lib/provider-route.ts`, `lib/forge-error.ts`, `lib/api/**` |
| app | `app.no-hydration-errors` | ci / both | Every route loads with zero console errors, page errors or hydration warnings, under next start and next dev, for a new visitor on a desktop and for a returning one on a phone with the light theme and a stored playground | none | `app/**`, `components/**`, `hooks/**`, `lib/**`, `scripts/verify/playground.mjs`, `next.config.ts`, `package.json` |
| benchmark | `benchmark.asks-only-with-a-store` | ci / hosted | A server with a benchmark store shows the notice and the switch, in both themes and at 390 px, with the composer in view, two equal buttons and both reachable by keyboard; its pages hold neither the store's address nor its secret, and opening them sends nothing. A server without a store shows neither and sends nothing | none | `app/layout.tsx`, `app/globals.css`, `components/benchmark/**`, `components/chat/chat-input.tsx`, `components/chat/chat-view.tsx`, `components/hydration-gate.tsx`, `components/modals/providers-modal.tsx`, `components/ui/switch.tsx`, `hooks/use-run-sharing-store.ts`, `lib/benchmark/**`, `lib/deployment/**`, `lib/persisted.ts`, `scripts/verify/benchmark-server.mjs`, `package.json` |
| benchmark | `benchmark.leaderboard` | ci / hosted | The benchmark page opens on the visitor's GPU group and ranks models by standard runs of the newest workload and library only: near ties share a range of places, four runs get no place, an unreliable model is flagged and last, and real use is shown unranked. Filters, another group and a new run change it live. An empty group offers a benchmark, a store that fails or can't be reached says so, and a Forge without a store shows a message and no menu entry. It fits 390 px and works from the keyboard | none | `app/benchmark/**`, `app/layout.tsx`, `components/benchmark/**`, `components/sidebar/**`, `components/ui/button.tsx`, `components/ui/dropdown-menu.tsx`, `convex/**`, `hooks/use-convex-client.ts`, `hooks/use-open-model.ts`, `lib/benchmark/**`, `lib/browser-models/run-record.ts`, `lib/browser-models/webgpu.ts`, `lib/client-env.ts`, `lib/deployment/**`, `lib/models.ts`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/run-record.mjs`, `package.json` |
| benchmark | `benchmark.one-record-per-reply` | ci / both | Each on-device chat reply sends one record, under the model that wrote it: a finished one, one cut off by switching model, one stopped, one regenerated, one that failed and its retry, and one that finishes after its chat was left. A message that first failed for want of a token sends one once an on-device model answers it, and none when the token arrives | none | `components/benchmark/run-sharing-notice.tsx`, `components/chat/chat-view.tsx`, `components/chat/model-chip.tsx`, `hooks/use-conversation.ts`, `hooks/use-run-sharing-store.ts`, `lib/benchmark/**`, `lib/deployment/**`, `lib/browser-models/**`, `lib/browser-transport.ts`, `lib/conversation.ts`, `lib/lifetime.ts`, `lib/transport-kind.ts`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/budgets.mjs`, `scripts/verify/stand-in-model.mjs`, `package.json` |
| benchmark | `benchmark.prompt-fits` | catalog + hub / node | The standard chat prompt is between 256 and 1,024 tokens, chat template included, for every curated chat model that runs in the browser and for the tokenizer families people open from the Hub | none | `lib/benchmark/workloads.ts`, `lib/models.ts`, `package.json`, `pnpm-lock.yaml` |
| benchmark | `benchmark.real-use-sends-records` | ci / local | A finished playground run sends exactly one record, whose keys are the schema's and which holds none of the text put in the run; nothing is sent before the notice was on screen, after turning it off (even in another tab, with the model still running), under Global Privacy Control, when the browser can't store the answer, or once the server says it has no store; a store that hangs, fails or can't be reached changes nothing for the run | none | `app/api/runs/**`, `app/layout.tsx`, `components/benchmark/**`, `components/hydration-gate.tsx`, `components/modals/providers-modal.tsx`, `convex/**`, `hooks/use-run-sharing-store.ts`, `lib/api/**`, `lib/benchmark/**`, `lib/deployment/**`, `lib/browser-models/**`, `lib/forge-error.ts`, `lib/persisted.ts`, `lib/playground/bridge.ts`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/playground.mjs`, `scripts/verify/run-record.mjs`, `scripts/verify/trap.mjs`, `package.json` |
| benchmark | `benchmark.record-holds-no-text` | gpu / hosted | The records of a chat reply, a stopped reply, a playground run, a failed run and a load hold exactly the allowed keys, and none of the marker text put in the prompt, the attached file, its name, the playground's inputs, the model's output and the error | none | `lib/browser-models/**`, `lib/browser-transport.ts`, `lib/playground/bridge.ts`, `lib/forge-error.ts`, `lib/tasks.ts`, `scripts/verify/chat.mjs`, `scripts/verify/fake-worker.mjs`, `scripts/verify/playground.mjs`, `scripts/verify/run-record.mjs`, `scripts/verify/trap.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| benchmark | `benchmark.runs-api` | ci / hosted | /api/runs stores a real record in Convex and refuses extra keys, text, impossible numbers, an oversized body and a model that is private, does another task or can't be checked; the sender's address, browser and cookies reach neither Convex, the Hub nor the log; without a Convex deployment it answers not-configured and asks nobody | none | `app/api/runs/**`, `convex/**`, `convex.json`, `lib/api/**`, `lib/benchmark/**`, `lib/deployment/**`, `lib/browser-models/run-record.ts`, `lib/forge-error.ts`, `lib/models.ts`, `lib/tasks.ts`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/reroute-hub.mjs`, `scripts/verify/run-record.mjs`, `package.json` |
| benchmark | `benchmark.standard-chat` | gpu / hosted | Benchmarking the on-device chat model from the model menu runs the chat-v1 prompt once to warm up and three times measured, exactly 128 new tokens each, and sends one standard record whose numbers are the medians of the three; the dialog shows them with the GPU group; cancelling mid-reply stops the model and sends nothing, and the next message is recorded as use | none | `components/benchmark/**`, `components/chat/model-chip.tsx`, `components/modals/benchmark-modal.tsx`, `hooks/use-run-sharing-store.ts`, `lib/benchmark/**`, `lib/deployment/**`, `lib/browser-models/**`, `lib/lifetime.ts`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/chat.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| benchmark | `benchmark.standard-run` | ci / local | After a model's first load its benchmark is offered once and starts only when asked; a whole playground benchmark sends one standard record, the median of its five measured runs, and the person's next run is recorded as use; cancelling it, leaving the tab during a run or starting another job sends nothing for it; a model that fails sends one failure; with sharing off, under Global Privacy Control or without a store it shows its result and sends nothing. It fits 390 px in both themes and works from the keyboard | none | `app/layout.tsx`, `components/benchmark/**`, `components/chat/chat-view.tsx`, `components/chat/model-chip.tsx`, `components/chat/playground-view.tsx`, `components/modals/benchmark-modal.tsx`, `components/modals/modal-provider.tsx`, `components/ui/dialog.tsx`, `hooks/use-benchmark-offer-store.ts`, `hooks/use-modal-store.ts`, `hooks/use-model-store.ts`, `hooks/use-run-sharing-store.ts`, `lib/benchmark/**`, `lib/deployment/**`, `lib/browser-models/**`, `lib/lifetime.ts`, `public/benchmark/**`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/playground.mjs`, `scripts/verify/run-record.mjs`, `scripts/verify/trap.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| chat | `chat.byo-stop-settles` | ci / local | Pressing Stop mid-reply on the user's own local endpoint returns the composer to Send within 2 s, aborts the request to the endpoint and the reply stops growing | none | `lib/local-chat-transport.ts`, `lib/deployment/client.ts`, `lib/conversation.ts`, `hooks/use-conversation.ts`, `components/chat/chat-input.tsx`, `components/chat/chat-view.tsx`, `components/modals/providers-modal.tsx`, `scripts/verify/budgets.mjs` |
| chat | `chat.follow-up-keeps-its-file` | ci / local | A file attached to a later message of a chat reaches the model as text, while the chat keeps showing the file's name and what the user typed, not the file's contents | 113cd8c | `hooks/use-conversation.ts`, `hooks/use-chat-store.ts`, `lib/conversation.ts`, `lib/attachments.ts`, `components/chat/chat-input.tsx`, `components/chat/message-list.tsx`, `scripts/verify/budgets.mjs` |
| chat | `chat.reply-streams` | ci / local | The first words of a reply show while the rest is still being written, in a chat opened from the sidebar, in one opened by its URL, and in one just switched to another model | 0a37a74 | `hooks/use-conversation.ts`, `lib/conversation.ts`, `lib/transport-kind.ts`, `lib/local-chat-transport.ts`, `components/chat/model-chip.tsx`, `components/chat/chat-view.tsx`, `scripts/verify/budgets.mjs`, `package.json` |
| chat | `chat.silence-is-not-a-failed-model` | ci / local | Dictating with nobody speaking tells the user no speech was heard and what to try, and the job ends as no-speech rather than as a failure of the model | 445c7db | `lib/browser-models/**`, `lib/dictation.ts`, `lib/forge-error.ts`, `hooks/use-dictation.ts`, `components/chat/chat-input.tsx`, `scripts/verify/trap.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| chat | `chat.stop-settles` | gpu / hosted | Stop on the on-device chat model while it loads means the model stops at its first token once loaded, and Stop mid-reply gives Send back within 2 s with no further tokens; stopping dictation always ends transcribing, even after the microphone went away | d25cffa, c700494 | `lib/browser-models/**`, `lib/browser-transport.ts`, `lib/conversation.ts`, `lib/dictation.ts`, `hooks/use-dictation.ts`, `hooks/use-conversation.ts`, `components/chat/chat-input.tsx`, `components/chat/chat-view.tsx`, `scripts/verify/chat.mjs`, `package.json` |
| chat | `chat.stop-while-loading` | gpu / hosted | Pressing Stop while the on-device chat model is still loading gives Send back within 2 s; a message sent while that load is still finishing gets its reply, and the stopped one never produces a token | a9c461f | `lib/browser-models/**`, `lib/browser-transport.ts`, `lib/conversation.ts`, `hooks/use-conversation.ts`, `components/chat/chat-input.tsx`, `scripts/verify/chat.mjs` |
| chat | `chat.switch-mid-reply` | ci / local | Switching model while a reply streams stops that reply and drops its half, keeps the question once, and sends the next message to the new model with the whole conversation; Stop, Regenerate and a reload then work on it | 0a37a74 | `hooks/use-conversation.ts`, `hooks/use-chat-store.ts`, `lib/conversation.ts`, `lib/transport-kind.ts`, `lib/local-chat-transport.ts`, `components/chat/model-chip.tsx`, `components/chat/chat-view.tsx`, `scripts/verify/budgets.mjs`, `package.json` |
| chat | `chat.tokens-are-measured` | gpu / hosted | A reply's token counts match the model's own tokenizer applied to the prompt and the reply; a run told to produce exactly 128 tokens reports 128; time to first token and the decode rate match when the page saw the text arrive; the composer shows that decode rate | none | `lib/browser-models/**`, `lib/browser-transport.ts`, `hooks/use-model-perf-store.ts`, `components/chat/model-chip.tsx`, `scripts/verify/chat.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| home | `home.gallery-is-curated` | ci / hosted | A Hub model the user opened earlier (in a v1 persisted store) never shows in the landing gallery; the cards match a fresh profile's curated set | 9d57107 | `app/page.tsx`, `app/layout.tsx`, `components/chat/chat-placeholder.tsx`, `components/hydration-gate.tsx`, `hooks/use-model-store.ts`, `lib/models.ts` |
| hosted | `hosted.dev-offers-ollama` | ci / local | Under next dev on localhost, where the user's own Ollama works, both sections of the Providers dialog offer it and the Downloaded page has its section | none | `components/modals/providers-modal.tsx`, `app/models/downloaded/**`, `app/layout.tsx`, `lib/connection.ts`, `lib/deployment/**`, `scripts/verify/providers.mjs` |
| hosted | `hosted.local-offer-is-honoured` | ci / hosted | A production build opened on localhost offers Ollama, in Providers and on the Downloaded page, only if its server saves a localhost endpoint | 27465e9 | `components/modals/providers-modal.tsx`, `app/models/downloaded/**`, `app/api/chat-provider/**`, `app/layout.tsx`, `hooks/use-provider-store.ts`, `lib/connection.ts`, `lib/deployment/**`, `lib/provider-route.ts`, `scripts/verify/providers.mjs` |
| hosted | `hosted.no-ollama` | ci / hosted | On a deploy, where the user's localhost is out of reach, neither section of the Providers dialog offers Ollama and the Downloaded page has no Ollama section | 82f6b47, 1d3e336 | `components/modals/providers-modal.tsx`, `app/models/downloaded/**`, `lib/connection.ts`, `lib/deployment/**`, `app/layout.tsx`, `scripts/verify/providers.mjs` |
| hosted | `hosted.policy` | ci / hosted | A production server never fetches a private address for a user's endpoint: not when saving it, not through a redirect, not from a stored connection, and not when an IPv6 address carries it. It refuses localhost with local-when-hosted and 169.254.169.254 with endpoint-refused, and marks the credential cookie Secure and HttpOnly | f154210, 9bb56d0, 5d44f13 | `app/api/**`, `lib/api/**`, `lib/provider-route.ts`, `lib/deployment/**`, `lib/connection.ts`, `lib/forge-error.ts`, `lib/playground/codegen-provider.ts` |
| layout | `dialogs.content-reachable` | ci / hosted | On a phone (390x844), on one with a short screen (390x480) and on one held sideways (844x390), every row, field and button of the Providers, rename, delete, remove-model and command dialogs, and of the benchmark dialog in each of its states, can be brought fully on screen; so can the search dialog's on the tall one | 7c13150 | `components/modals/**`, `components/command-palette/**`, `components/ui/dialog.tsx`, `app/globals.css`, `scripts/verify/dialogs.mjs`, `scripts/verify/layout.mjs`, `scripts/verify/stand-in-model.mjs` |
| layout | `dialogs.search-fits-short-screen` | ci / hosted | With enough chats to fill it, the search dialog keeps its search field and every result reachable on a short phone screen (390x480) and on a phone held sideways (844x390) | 2d8caa7 | `components/modals/search-chats-modal.tsx`, `components/modals/spotlight-dialog.tsx`, `components/ui/dialog.tsx`, `app/globals.css`, `scripts/verify/dialogs.mjs`, `scripts/verify/layout.mjs` |
| layout | `rhythm.audit` | ci / hosted | On the landing page, model search, downloaded models, a chat, a playground, a share link and the benchmark with results, without any and without a store, at 1280 and 390 px, every vertical margin, padding and row gap above 4 px that Forge sets is on the spacing scale (8, 12, 16, 24, 32, 40 px) | de05c3c | `app/**`, `components/**`, `scripts/verify/rhythm.mjs`, `scripts/verify/layout.mjs`, `scripts/verify/hub-search.mjs`, `scripts/verify/playground.mjs`, `scripts/verify/benchmark-server.mjs`, `scripts/verify/run-record.mjs` |
| models | `catalog.curated-models` | catalog + hub / node | Every curated browser model's architecture is one transformers.js builds, its pipeline files exist on the Hub, and every size Forge shows for it is within 10% of those files' total | none | `lib/models.ts`, `lib/tasks.ts`, `lib/browser-models/**`, `package.json`, `pnpm-lock.yaml` |
| models | `models.broken-is-quarantined` | gpu / hosted | After a Hub model the user opened traps ONNX Runtime, a reload no longer offers it on the landing page or in the model picker, the Downloaded page offers Remove for it, and the store records it as broken | 69f7771 | `hooks/use-model-store.ts`, `lib/forge-error.ts`, `lib/browser-models/**`, `lib/playground/**`, `components/chat/chat-placeholder.tsx`, `components/chat/model-chip.tsx`, `app/models/downloaded/**`, `scripts/verify/trap.mjs` |
| models | `models.cpu-fallback-is-reported` | gpu / hosted | When WebGPU can't create a playground model's session, the run finishes on the CPU with nothing for the user to do, a run queued behind it finishes too, both report that they ran on WASM, and the load reports its whole time without a split | 04ab8eb | `lib/browser-models/**`, `lib/forge-error.ts`, `scripts/verify/playground.mjs`, `scripts/verify/trap.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| models | `models.load-is-measured` | ci / local | A playground run reports whether its model was downloaded, read from the cache or already loaded, how long getting the files and creating the session took, and that it ran on the CPU; every duration fits what the page's clock saw, and the playground shows the same numbers | none | `lib/browser-models/**`, `lib/playground/bridge.ts`, `hooks/use-model-perf-store.ts`, `components/chat/playground-view.tsx`, `scripts/verify/playground.mjs`, `scripts/verify/trap.mjs`, `scripts/verify/worker-traffic.mjs`, `package.json` |
| models | `models.load-progress` | ci / local | While a model downloads, the percentage is the share of all its bytes: near 0 while only the small files have arrived, the graph's share once the graph has, and 100 only when the last file lands; it never goes back | 61e4650 | `lib/browser-models/**`, `lib/deployment/client.ts`, `lib/playground/bridge.ts`, `scripts/verify/playground.mjs`, `scripts/verify/trap.mjs`, `package.json` |
| models | `models.persisted-catalog` | ci / hosted | When a v1 store holds an old copy of a curated model, the user sees today's lib/models.ts values on the landing card, in the model picker and in the dtype its playground shares, keeps the Hub model they opened, and the store is migrated to version 2 | 69f7771 | `hooks/use-model-store.ts`, `lib/models.ts`, `components/chat/chat-placeholder.tsx`, `components/chat/model-chip.tsx`, `components/chat/playground-view.tsx`, `components/hydration-gate.tsx`, `lib/playground/share.ts`, `lib/persisted.ts` |
| models | `models.size-is-real` | ci + hub / hosted | A /models search row for a model with external data (.onnx_data) shows at least its real download; curated landing cards show sizes within 10% of their files; sizes are looked up only for rows on screen | none | `app/models/**`, `components/models/**`, `components/chat/chat-placeholder.tsx`, `lib/hf-search.ts`, `lib/browser-models/**`, `lib/client-env.ts`, `lib/models.ts`, `lib/tasks.ts`, `package.json` |
| models | `worker.recovers` | gpu / hosted | After a Hub model traps ONNX Runtime in the shared worker, the next model the user opens in the same tab (SegFormer in a playground) still loads and runs | e016e15 | `lib/browser-models/**`, `lib/browser-transport.ts`, `lib/playground/**`, `components/chat/playground-view.tsx`, `scripts/verify/playground.mjs`, `scripts/verify/trap.mjs`, `package.json` |
| models | `worker.survives-a-failed-run` | ci / local | After a model's run fails with an ordinary ONNX Runtime error, the next model the user opens in the same tab still loads and runs | a2f105e | `lib/browser-models/**`, `lib/playground/bridge.ts`, `components/chat/playground-view.tsx`, `scripts/verify/playground.mjs`, `scripts/verify/trap.mjs`, `package.json` |
| perf | `perf.code-block-renders` | ci / local | A finished code block stays the same element, and renders at most 3 times, while 200 more tokens of the reply stream in below it | 6401e46 | `components/chat/markdown.tsx`, `components/chat/code-block.tsx`, `components/chat/message-list.tsx`, `components/chat/chat-view.tsx`, `hooks/use-conversation.ts`, `lib/conversation.ts`, `scripts/verify/budgets.mjs`, `package.json` |
| perf | `perf.search-dialog-renders` | ci / local | While a reply streams 200 tokens behind it, an open Search chats dialog renders at most 3 times and changes the DOM at most 3 times | 33d31f8 | `components/modals/search-chats-modal.tsx`, `components/modals/spotlight-dialog.tsx`, `components/ui/dialog.tsx`, `hooks/use-chat-store.ts`, `hooks/use-conversation.ts`, `lib/conversation.ts`, `lib/local-chat-transport.ts`, `scripts/verify/budgets.mjs` |
| perf | `perf.search-requests` | ci / local | Typing 8 characters in the /models search sends at most 1 search request, and never re-reads the whole model cache | 1ad7c4b | `app/models/page.tsx`, `lib/hf-search.ts`, `lib/lifetime.ts`, `lib/browser-models/**`, `scripts/verify/hub-search.mjs` |
| perf | `perf.sidebar-renders` | ci / local | While a reply streams 200 tokens, the sidebar's recent chats render at most 3 times and change the DOM at most 3 times | 82a1469 | `components/sidebar/**`, `components/ui/sidebar.tsx`, `app/layout.tsx`, `hooks/use-chat-store.ts`, `hooks/use-conversation.ts`, `lib/conversation.ts`, `lib/local-chat-transport.ts`, `scripts/verify/budgets.mjs` |
| perf | `perf.size-lookups` | ci / local | After typing 8 characters in the /models search, download sizes are looked up for no more models than there are rows on screen | 1ad7c4b | `app/models/page.tsx`, `components/models/**`, `lib/hf-search.ts`, `lib/lifetime.ts`, `lib/browser-models/**`, `scripts/verify/hub-search.mjs` |
| playground | `lifetime.codegen` | ci / local | Opening a new playground under next dev (StrictMode mounts it twice) leaves exactly one codegen request in flight and the status reads generating, never 'Stopped'; leaving the page aborts that request | d0ef1bd, 99913be, 397440b | `components/chat/playground-view.tsx`, `lib/lifetime.ts`, `lib/playground/codegen-client.ts`, `lib/api/client.ts`, `next.config.ts` |
| playground | `playground-wasm-segformer` | ci + hub / local | With no GPU, the curated SegFormer runs on WASM through the iframe's forge.run, the bridge and the real worker, and its output matches the image-segmentation Shape | none | `lib/browser-models/**`, `lib/deployment/client.ts`, `lib/output-shape.ts`, `lib/models.ts`, `lib/tasks.ts`, `lib/playground/**`, `components/chat/playground-view.tsx`, `scripts/verify/playground.mjs`, `scripts/verify/fixtures/**`, `package.json`, `pnpm-lock.yaml` |
| playground | `tasks.outputs-match-contract` | gpu / hosted | Every curated playground model, given a committed fixture through the iframe's forge.run, the bridge and the warm WebGPU worker, returns output that matches its task's Shape | 12d5aab, 639640c | `lib/browser-models/**`, `lib/browser-transport.ts`, `lib/audio.ts`, `lib/output-shape.ts`, `lib/tasks.ts`, `lib/models.ts`, `lib/playground/**`, `components/chat/playground-view.tsx`, `scripts/verify/playground.mjs`, `scripts/verify/fixtures/**`, `package.json` |

Run one feature with `node scripts/verify/run.mjs --feature <feature>`. Features: `api`, `app`, `benchmark`, `chat`, `home`, `hosted`, `layout`, `models`, `perf`, `playground`.
<!-- feature-map:end -->

## Gotchas

- `next dev` holds a lock per checkout. If local launch fails because another `next dev` runs in the same checkout, use a separate worktree. Do not stop the other server.
- The landing gallery and stores rehydrate from localStorage in a mount effect. Wait for the network to settle and for two reads to agree before you assert on store-driven UI.
- Hosted pages load from `forge.test`, so `localhost`-only behaviour (Ollama, local endpoints) is absent there by design. Use `local` mode for it.
- The gpu layer is not run in CI. Say so when you report.
