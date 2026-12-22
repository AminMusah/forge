import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

import { ROOT } from "./harness.mjs";

/** The vertical spacing scale in px. Up to INSET is a control's own inset (a pill's py-0.5), not rhythm. */
export const SCALE = [8, 12, 16, 24, 32, 40];
export const INSET = 4;

/** The px of each --spacing-* token in app/globals.css, by name. None before Forge had any. */
export const TOKENS = Object.fromEntries(
  [...fs.readFileSync(path.join(ROOT, "app/globals.css"), "utf8").matchAll(/--spacing-([\w-]+):\s*([\d.]+)rem/g)].map(([, name, rem]) => [name, rem * 16])
);

const PREFIXES = {
  "margin-top": ["mt", "my", "m"],
  "margin-bottom": ["mb", "my", "m"],
  "padding-top": ["pt", "py", "p"],
  "padding-bottom": ["pb", "py", "p"],
  "row-gap": ["gap-y", "gap"],
};

/** The px a spacing class sets, e.g. sm:mt-1.5 -> 6 and gap-stack-xs -> 8. Null for any other class. */
export function spacingOf(token, prefixes) {
  const utility = token.slice(token.lastIndexOf(":") + 1);
  const [, sign, prefix, step, arbitrary, unit, name] = /^(-?)([a-z]+(?:-y)?)-(?:([\d.]+)|\[([\d.]+)(px|rem)\]|([a-z][\w-]*))$/.exec(utility) ?? [];
  if (!prefix || !prefixes.includes(prefix)) return null;
  if (name && !(name in TOKENS)) return null;
  const px = name ? TOKENS[name] : step ? Number(step) * 4 : Number(arbitrary) * (unit === "rem" ? 16 : 1);
  return sign ? -px : px;
}

function sourceFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { recursive: true })
    .map((file) => `${dir}/${file.replaceAll("\\", "/")}`)
    .filter((file) => file.endsWith(".tsx"))
    .sort();
}

/** Every string in the app's components that could be a class list, with where it is written. */
export function classLiterals() {
  const literals = [];
  for (const file of ["app", "components"].flatMap(sourceFiles)) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node) => {
      if (ts.isStringLiteralLike(node)) {
        const tokens = node.text.split(/\s+/).filter(Boolean);
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        if (tokens.length) literals.push({ tokens, at: `${file}:${line + 1}`, vendored: file.startsWith("components/ui/") });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return literals;
}

/**
 * The literal that sets this spacing: the longest one whose classes are all on the
 * element. Lists written twice can't be told apart, so `at` names every place.
 */
function writtenAt(literals, classes, prefixes, px) {
  const on = new Set(classes);
  const [best, ...rest] = literals
    .filter(({ tokens }) => tokens.some((token) => on.has(token) && spacingOf(token, prefixes) === px))
    // cn() drops a vendored class the caller overrides, so only the app's own lists must match whole.
    .filter(({ tokens, vendored }) => vendored || tokens.every((token) => on.has(token)))
    .sort((a, b) => Number(a.vendored) - Number(b.vendored) || b.tokens.length - a.tokens.length);
  if (!best) return null;
  const twins = rest.filter(({ tokens }) => tokens.join(" ") === best.tokens.join(" "));
  return { ...best, at: [best, ...twins].map(({ at }) => at).join(" or ") };
}

/** Every vertical margin, padding and row gap above INSET that moves something on the open page. */
export function measureSpacing(page) {
  return page.evaluate(
    ({ properties, inset }) => {
      const pathOf = (el) => {
        const steps = [];
        for (let node = el; node !== document.body; node = node.parentElement) {
          const twins = [...node.parentElement.children].filter((sibling) => sibling.tagName === node.tagName);
          steps.unshift(node.tagName.toLowerCase() + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ""));
        }
        return ["body", ...steps].join(" > ");
      };
      // On a row whose items all sit on one line, `gap` also computes a row-gap that separates nothing.
      const separatesRows = (el) => {
        const boxes = [...el.children]
          .filter((child) => child.checkVisibility() && !["absolute", "fixed"].includes(getComputedStyle(child).position))
          .map((child) => child.getBoundingClientRect());
        return boxes.some((a) => boxes.some((b) => b.top >= a.bottom));
      };
      const found = [];
      for (const el of document.body.querySelectorAll("*")) {
        if (!el.checkVisibility() || el.closest("svg, [data-sonner-toaster], nextjs-portal")) continue;
        const styles = el.computedStyleMap();
        for (const property of properties) {
          const value = styles.get(property);
          if (value?.unit !== "px" || Math.abs(value.value) <= inset) continue;
          if (property === "row-gap" && !separatesRows(el)) continue;
          found.push({
            property,
            px: value.value,
            path: pathOf(el),
            element: el.tagName.toLowerCase(),
            slot: el.closest("[data-slot]") === el ? el.dataset.slot : null,
            classes: [...el.classList],
            parentClasses: [...(el.parentElement?.classList ?? [])],
          });
        }
      }
      return found;
    },
    { properties: Object.keys(PREFIXES), inset: INSET }
  );
}

/** Adds where each spacing is written, and leaves out what a vendored shadcn part sets for itself. */
export function appSpacing(measured, literals) {
  return measured.flatMap(({ classes, parentClasses, slot, ...spacing }) => {
    const { property, px } = spacing;
    const own = writtenAt(literals, classes, PREFIXES[property], px);
    const inherited = property.startsWith("margin") && writtenAt(literals, parentClasses, ["space-y"], px);
    const source = own || inherited || null;
    if (source ? source.vendored : slot) return [];
    const utility = source?.tokens.find((token) => spacingOf(token, own ? PREFIXES[property] : ["space-y"]) === px);
    return [{ ...spacing, at: source?.at ?? `<${spacing.element} class="${classes.join(" ")}">`, utility: utility ?? "(no class of ours)" }];
  });
}

export const onScale = (px) => SCALE.includes(px);

/** One line per place in the source and value, however many elements and views it reaches. */
export function groupSpacing(spacings) {
  const groups = new Map();
  for (const { at, utility, property, px, path: where, element, view } of spacings) {
    const key = `${at} ${utility} ${px}`;
    if (!groups.has(key)) groups.set(key, { at, utility, px, properties: new Set(), views: new Set(), elements: new Set(), element, example: where });
    const group = groups.get(key);
    group.properties.add(property);
    group.views.add(view);
    group.elements.add(`${view} ${where}`);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, properties: [...g.properties], views: [...g.views], elements: g.elements.size }))
    .sort((a, b) => a.at.localeCompare(b.at, "en", { numeric: true }) || a.px - b.px || a.utility.localeCompare(b.utility));
}
