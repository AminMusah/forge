import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Linter } from "eslint";

import config from "../eslint.config.mjs";
import forge from "./index.mjs";

const proofsDir = join(import.meta.dirname, "proofs");
const source = /\.tsx?$/;

const parser = config.find(
  (entry) => entry.languageOptions?.parser?.meta?.name === "typescript-eslint/parser",
)?.languageOptions.parser;
assert.ok(parser, "eslint.config.mjs no longer loads typescript-eslint/parser");

function lint(rule, file) {
  return new Linter().verify(
    readFileSync(file, "utf8"),
    [
      {
        files: ["**/*.ts", "**/*.tsx"],
        languageOptions: { parser },
        plugins: { forge },
        rules: { [`forge/${rule}`]: "error" },
      },
    ],
    file,
  );
}

const sources = (dir) => readdirSync(dir).filter((f) => source.test(f));

for (const rule of Object.keys(forge.rules)) {
  test(`forge/${rule} fires on every past mistake in proofs/${rule}/ and stays quiet on good/`, () => {
    const dir = join(proofsDir, rule);
    const bad = sources(dir);
    const good = sources(join(dir, "good"));
    assert.ok(bad.length > 0, `proofs/${rule}/ needs a <sha>.ts(x) excerpt of the pre-fix code`);
    assert.ok(good.length > 0, `proofs/${rule}/good/ needs the fixed counterpart`);

    for (const name of bad) {
      const sha = name.replace(source, "");
      const messages = lint(rule, join(dir, name));
      assert.deepEqual(messages.filter((m) => m.fatal), [], `${name} does not parse`);
      const reports = messages.filter((m) => m.ruleId === `forge/${rule}`);
      assert.ok(reports.length > 0, `forge/${rule} no longer reports ${rule}/${name}`);
      for (const { message } of reports) {
        assert.ok(message.includes(sha), `forge/${rule}'s message must name the commit it guards (${sha})`);
      }
    }

    for (const name of good) {
      assert.deepEqual(lint(rule, join(dir, "good", name)), [], `forge/${rule} reports good/${name}`);
    }
  });
}

test("every proof directory belongs to a forge rule", () => {
  const dirs = readdirSync(proofsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const { name } of dirs) assert.ok(name in forge.rules, `proofs/${name}/ has no forge/${name} rule`);
});
