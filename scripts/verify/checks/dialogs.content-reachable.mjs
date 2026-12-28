import assert from "node:assert/strict";

import { SCREENS, STATES, cutOffIn, seedDialogs } from "../dialogs.mjs";

export const id = "dialogs.content-reachable";
export const feature = "layout";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["7c13150a0dff07c7492505a2f683cf087aabe2d0"];
export const files = [
  "components/modals/**",
  "components/command-palette/**",
  "components/ui/dialog.tsx",
  "app/globals.css",
  "scripts/verify/dialogs.mjs",
  "scripts/verify/layout.mjs",
  "scripts/verify/local-model.mjs",
  "scripts/verify/stand-in-model.mjs",
];
export const asserts =
  "On a phone (390x844), on one with a short screen (390x480) and on one held sideways (844x390), every row, field and button of the Providers, rename, delete, remove-model and command dialogs, and of the benchmark, own-model and check dialogs in each of their states, can be brought fully on screen; so can the search dialog's on the tall one";
export const timeoutMs = 480_000;

const EVERY_SCREEN = ["Providers", "Rename chat", "Delete chat", "Remove downloaded model", "Command palette", ...STATES];

export async function run(ctx) {
  await seedDialogs(ctx.page, ctx.context);
  // Dialog by dialog: 7c13150 broke Providers, and older commits lack the later ones.
  for (const title of EVERY_SCREEN) {
    const problems = [];
    for (const screen of Object.keys(SCREENS)) problems.push(...(await cutOffIn(ctx, title, screen)));
    assert.equal(problems.length, 0, problems.join("\n"));
  }
  const search = await cutOffIn(ctx, "Search chats", "phone");
  assert.equal(search.length, 0, search.join("\n"));
}
