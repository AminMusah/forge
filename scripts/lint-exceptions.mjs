import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

const directive = /^\s*eslint-disable(?:-next-line|-line)?(?=\s|$)([^]*)$/;
const justification = /^(.+?)\s+\(expires (\d{4}-\d{2}-\d{2}), approved-by @?([\w-]+)\)$/;
const guarded = /^(forge|react-hooks)\//;

export const FORMAT = "-- <reason> (expires YYYY-MM-DD, approved-by <handle>)";

/** Problems with the eslint-disable comments in `comments` ({value, loc}) as of `today` (YYYY-MM-DD). */
export function exceptionProblems(comments, today) {
  const problems = [];
  for (const { value, loc } of comments) {
    const match = directive.exec(value);
    if (!match) continue;
    const body = match[1];
    const sep = body.search(/(^|\s)--\s/);
    const ruleList = (sep === -1 ? body : body.slice(0, sep)).split(",").map((r) => r.trim()).filter(Boolean);
    const reason = sep === -1 ? null : body.slice(sep).replace(/^\s*--\s+/, "").trim();
    if (ruleList.length > 0 && !ruleList.some((r) => guarded.test(r))) continue;
    const line = loc.start.line;
    const what = ruleList.length > 0 ? ruleList.join(", ") : "every rule";
    const parts = reason ? justification.exec(reason) : null;
    if (!parts) {
      problems.push({ line, message: `disables ${what} without "${FORMAT}"` });
    } else if (Number.isNaN(Date.parse(parts[2]))) {
      problems.push({ line, message: `"${parts[2]}" is not a date` });
    } else if (parts[2] < today) {
      problems.push({ line, message: `exception for ${what} expired on ${parts[2]} (approved by ${parts[3]})` });
    }
  }
  return problems;
}

async function main() {
  const eslint = new ESLint();
  const config = (await import("../eslint.config.mjs")).default;
  const parser = config.find(
    (entry) => entry.languageOptions?.parser?.meta?.name === "typescript-eslint/parser",
  )?.languageOptions.parser;
  if (!parser) throw new Error("eslint.config.mjs no longer loads typescript-eslint/parser");

  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(c|m)?(j|t)sx?$/.test(f));
  const today = new Date().toISOString().slice(0, 10);
  let failed = 0;
  for (const file of files) {
    if (await eslint.isPathIgnored(file)) continue;
    const text = readFileSync(file, "utf8");
    if (!text.includes("eslint-disable")) continue;
    const { comments } = parser.parseForESLint(text, { jsx: /x$/.test(file), filePath: file }).ast;
    for (const { line, message } of exceptionProblems(comments, today)) {
      console.error(`${file}:${line}  ${message}`);
      failed++;
    }
  }
  if (failed > 0) {
    console.error(`\n${failed} lint exception(s) need fixing. Remove the disable and fix the code, or justify it: // eslint-disable-next-line <rule> ${FORMAT}`);
    process.exit(1);
  }
  console.log("lint exceptions: every forge/* and react-hooks/* disable is justified and current");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
