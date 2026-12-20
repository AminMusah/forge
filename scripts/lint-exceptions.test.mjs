import assert from "node:assert/strict";
import { test } from "node:test";

import config from "../eslint.config.mjs";
import { exceptionProblems } from "./lint-exceptions.mjs";

const parser = config.find(
  (entry) => entry.languageOptions?.parser?.meta?.name === "typescript-eslint/parser",
).languageOptions.parser;

const problems = (code) =>
  exceptionProblems(parser.parseForESLint(code, { jsx: true }).ast.comments, "2026-12-20").map(
    (p) => p.message,
  );

test("a justified, current exception passes", () => {
  assert.deepEqual(
    problems("// eslint-disable-next-line forge/forward-abort-signal -- fire and forget (expires 2027-01-31, approved-by aminmusah)\nx();"),
    [],
  );
  assert.deepEqual(
    problems("{/* eslint-disable-next-line react-hooks/set-state-in-effect -- legacy (expires 2026-12-20, approved-by @aminmusah) */}"),
    [],
  );
});

test("other rules' disables are not this script's business", () => {
  assert.deepEqual(problems("// eslint-disable-next-line no-console\nconsole.log(1);"), []);
});

test("a forge or react-hooks disable without reason, expiry or approver fails", () => {
  assert.equal(problems("// eslint-disable-next-line forge/forward-abort-signal\nx();").length, 1);
  assert.equal(problems("// eslint-disable-line react-hooks/rules-of-hooks -- trust me\nx();").length, 1);
  assert.equal(problems("// eslint-disable-next-line no-console, forge/x -- why (expires 2027-01-01)\nx();").length, 1);
});

test("a disable that names no rule covers forge rules too", () => {
  assert.equal(problems("/* eslint-disable */").length, 1);
});

test("an expired exception fails", () => {
  assert.match(
    problems("// eslint-disable-next-line forge/x -- old (expires 2026-12-19, approved-by aminmusah)\nx();")[0],
    /expired on 2026-12-19/,
  );
});
