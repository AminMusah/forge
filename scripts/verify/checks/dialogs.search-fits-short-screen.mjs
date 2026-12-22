import assert from "node:assert/strict";

import { cutOffIn, seedDialogs } from "../dialogs.mjs";

export const id = "dialogs.search-fits-short-screen";
export const feature = "layout";
export const layer = "ci";
export const mode = "hosted";
export const guards = ["2d8caa74a5637c30645643ab136c95101774f03e"];
export const files = [
  "components/modals/search-chats-modal.tsx",
  "components/modals/spotlight-dialog.tsx",
  "components/ui/dialog.tsx",
  "app/globals.css",
  "scripts/verify/dialogs.mjs",
  "scripts/verify/layout.mjs",
];
export const asserts =
  "With enough chats to fill it, the search dialog keeps its search field and every result reachable on a short phone screen (390x480) and on a phone held sideways (844x390)";

export async function run(ctx) {
  await seedDialogs(ctx.page, ctx.context);
  const problems = [];
  for (const screen of ["short", "landscape"]) problems.push(...(await cutOffIn(ctx, "Search chats", screen)));
  assert.equal(problems.length, 0, problems.join("\n"));
}
