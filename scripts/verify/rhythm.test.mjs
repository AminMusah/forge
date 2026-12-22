import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ROOT, importApp } from "./harness.mjs";
import { INSET, SCALE, TOKENS, spacingOf } from "./rhythm.mjs";

const { cn } = await importApp("lib/utils.ts");
const css = fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
const named = (kind) => [...css.matchAll(new RegExp(`--${kind}-([\\w-]+):\\s*[\\d.]+rem`, "g"))].map(([, name]) => name);

test("the spacing tokens and the scale the audit holds pages to are the same distances", () => {
  assert.ok(Object.keys(TOKENS).length > 0);
  const distances = [...new Set(Object.values(TOKENS))].filter((px) => px > INSET);
  assert.deepEqual(distances.sort((a, b) => a - b), SCALE);
});

test("a later class still overrides an earlier one when either is a token", () => {
  for (const name of Object.keys(TOKENS)) {
    for (const prefix of ["py", "p", "mt", "mb", "gap", "gap-y", "space-y"]) {
      assert.equal(cn(`${prefix}-${name}`, `${prefix}-4`), `${prefix}-4`);
      assert.equal(cn(`${prefix}-4`, `${prefix}-${name}`), `${prefix}-${name}`);
    }
    assert.equal(cn(`pt-4 sm:py-4`, `p-${name}`), `sm:py-4 p-${name}`);
  }
  const radii = named("radius");
  const sizes = named("text");
  assert.ok(radii.includes("control") && sizes.includes("composer"));
  for (const name of radii) assert.equal(cn("rounded-md", `rounded-${name}`), `rounded-${name}`);
  for (const name of sizes) {
    assert.equal(cn("text-sm", `text-${name}`), `text-${name}`);
    assert.equal(cn(`text-${name}`, "text-muted-foreground"), `text-${name} text-muted-foreground`);
  }
});

test("a finding can name the token class that set a distance", () => {
  assert.equal(spacingOf("sm:gap-stack-xs", ["gap-y", "gap"]), 8);
  assert.equal(spacingOf("py-page-y", ["pt", "py", "p"]), 24);
  assert.equal(spacingOf("space-y-stack-md", ["space-y"]), 16);
  assert.equal(spacingOf("-mt-stack-xl", ["mt"]), -40);
  assert.equal(spacingOf("mt-1.5", ["mt"]), 6);
  assert.equal(spacingOf("mt-[1rem]", ["mt"]), 16);
  assert.equal(spacingOf("mt-auto", ["mt"]), null);
  assert.equal(spacingOf("gap-x-stack-xs", ["gap-y", "gap"]), null);
});
