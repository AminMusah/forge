import assert from "node:assert/strict";
import { test } from "node:test";

import { Linter } from "eslint";

import forge from "./index.mjs";

/** The classes the rule reports in this code, in order. */
function reported(code) {
  const messages = new Linter().verify(code, {
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { forge },
    rules: { "forge/rhythm-tokens": "error" },
  });
  assert.deepEqual(messages.filter((m) => m.fatal), []);
  return messages.map((m) => /^"([^"]+)"/.exec(m.message)[1]);
}

const inClassName = (classes) => reported(`<p className="${classes}" />`);

test("a number that spaces blocks vertically is reported behind any variant, sign or !", () => {
  for (const cls of [
    "mt-2", "mb-1.5", "my-3", "m-4", "pt-2", "pb-4", "py-10", "p-3", "mbs-2", "pbe-2", "space-y-4", "gap-y-2",
    "sm:py-8", "dark:sm:mt-6", "hover:!mt-2", "mt-2!", "!mt-2", "-mt-2", "sm:-my-3", "last:mb-6",
    "[&_p]:mt-3", "data-[state=open]:py-2", "has-[a:hover]:py-2", "group-hover/row:mb-2",
    "mt-[7px]", "py-[5%]", "mt-[calc(1rem+2px)]", "pt-(--gap)", "[margin-top:7px]", "sm:[row-gap:10px]", "[padding:1rem_0]",
  ]) {
    assert.deepEqual(inClassName(`flex ${cls} text-sm`), [cls]);
  }
});

test("tokens, control insets, resets and horizontal spacing are not", () => {
  assert.deepEqual(
    inClassName("mt-stack-xs -mt-stack-md sm:py-page-y! gap-y-stack-sm space-y-stack-2xs py-0.5 mt-1 p-0 last:mb-0 pt-px my-auto px-4 ml-5 pl-3 mx-auto gap-x-6 space-x-4 [margin-left:4px]"),
    [],
  );
});

test("gap counts only where the same class list can stack its children", () => {
  for (const stack of ["flex-col", "flex-wrap", "grid", "inline-grid", "sm:grid", "md:flex-col", "flex-col-reverse", "grid-cols-2"]) {
    assert.deepEqual(inClassName(`${stack} gap-3`), ["gap-3"]);
  }
  assert.deepEqual(inClassName("flex items-center gap-3"), []);
});

test("a lone px or rem length is reported on any utility; a formula, a ratio or a breakpoint is not", () => {
  for (const cls of ["rounded-[10px]", "text-[15px]", "sm:w-[340px]", "text-[length:0.7rem]", "top-[-3px]", "text-[15px]/6", "ring-[3PX]"]) {
    assert.deepEqual(inClassName(cls), [cls]);
  }
  assert.deepEqual(inClassName("h-[calc(100svh-40px)] max-h-[85vh] text-[0.85em] grid-rows-[auto_1fr] min-[900px]:flex bg-[#123524]"), []);
});

test("class lists are found wherever they are written", () => {
  assert.deepEqual(reported('cn("mb-3", className, open && "mt-4", wide ? "pt-2" : "pt-3", { "pb-6": last }, ["my-2"])'), ["mb-3", "mt-4", "pt-2", "pt-3", "pb-6", "my-2"]);
  assert.deepEqual(reported('cva("py-2", { variants: { size: { lg: "py-6", sm: ["py-0.5"] } }, compoundVariants: [{ className: "mt-8" }] })'), ["py-2", "py-6", "mt-8"]);
  assert.deepEqual(reported("<p className={`flex-col ${open ? 'mt-4' : ''} gap-3`} />"), ["gap-3", "mt-4"]);
  assert.deepEqual(reported('const row = "flex flex-col gap-3"; <p className={row} />'), ["gap-3"]);
});
