/**
 * A task's output contract as ONE value with two readers: renderShape() writes
 * the type the codegen prompt shows, checkShape() tests a real output against
 * it. A rule's `says` is both the prose the prompt carries and the message a
 * failed check reports, so the promise and the check can't drift apart.
 *
 * No imports, and only syntax Node can strip: the verify harness imports this
 * file directly, and the worker can too.
 */

export type TypedArrayName = "Uint8ClampedArray" | "Uint8Array" | "Float32Array";

export interface Rule {
  says: string;
  /** Absent for guidance a check can't decide (what a pixel value means). */
  holds?: (value: unknown) => boolean;
}

export type Shape = (
  | { kind: "string" }
  | { kind: "number" }
  | { kind: "null" }
  | { kind: "undefined" }
  | { kind: "typed"; name: TypedArrayName }
  | { kind: "array"; item: Shape }
  | { kind: "object"; fields: Readonly<Record<string, Shape>> }
  | { kind: "union"; options: readonly Shape[] }
) & { rules: readonly Rule[] };

export const string = (): Shape => ({ kind: "string", rules: [] });
export const number = (): Shape => ({ kind: "number", rules: [] });
export const nullable = (shape: Shape): Shape => ({
  kind: "union",
  options: [shape, { kind: "null", rules: [] }],
  rules: [],
});
export const optional = (shape: Shape): Shape => ({
  kind: "union",
  options: [shape, { kind: "undefined", rules: [] }],
  rules: [],
});
export const typed = (name: TypedArrayName): Shape => ({ kind: "typed", name, rules: [] });
export const array = (item: Shape): Shape => ({ kind: "array", item, rules: [] });
export const object = (fields: Record<string, Shape>): Shape => ({ kind: "object", fields, rules: [] });

/** Attaches a rule. Without `holds` it is prompt guidance only. */
export function rule<T>(shape: Shape, says: string, holds?: (value: T) => boolean): Shape {
  return { ...shape, rules: [...shape.rules, { says, holds: holds as Rule["holds"] }] };
}

export function renderShape(shape: Shape): string {
  const type = renderType(shape);
  return shape.rules.length ? `${type} /* ${shape.rules.map((r) => r.says).join("; ")} */` : type;
}

function renderType(shape: Shape): string {
  switch (shape.kind) {
    case "string":
    case "number":
    case "null":
    case "undefined":
      return shape.kind;
    case "typed":
      return shape.name;
    case "array":
      return `Array<${renderShape(shape.item)}>`;
    case "object":
      return `{ ${Object.entries(shape.fields)
        .map(([key, field]) => `${key}: ${renderShape(field)}`)
        .join("; ")} }`;
    case "union":
      return shape.options.map(renderShape).join(" | ");
  }
}

/** Every way `value` breaks `shape`, as `<path>: <problem>`. Empty means it conforms. Extra fields are allowed. */
export function checkShape(shape: Shape, value: unknown, path = "output"): string[] {
  const problems = checkType(shape, value, path);
  if (problems.length) return problems;
  return shape.rules
    .filter((r) => r.holds && !r.holds(value))
    .map((r) => `${path}: ${r.says}`);
}

function checkType(shape: Shape, value: unknown, path: string): string[] {
  const got = describe(value);
  const expected = (what: string) => [`${path}: expected ${what}, got ${got}`];
  switch (shape.kind) {
    case "string":
    case "number":
      return typeof value === shape.kind && !Number.isNaN(value) ? [] : expected(shape.kind);
    case "null":
      return value === null ? [] : expected("null");
    case "undefined":
      return value === undefined ? [] : expected("undefined");
    case "typed":
      // By tag, not instanceof: a typed array that crossed a realm (postMessage
      // into the iframe, or a test harness) fails instanceof but is still one.
      return got === shape.name ? [] : expected(shape.name);
    case "array":
      if (!Array.isArray(value)) return expected("an array");
      return value.flatMap((item, i) => checkShape(shape.item, item, `${path}[${i}]`));
    case "object": {
      if (got !== "object") return expected("an object");
      const record = value as Record<string, unknown>;
      return Object.entries(shape.fields).flatMap(([key, field]) =>
        checkShape(field, record[key], `${path}.${key}`)
      );
    }
    case "union":
      return shape.options.some((option) => checkShape(option, value, path).length === 0)
        ? []
        : expected(shape.options.map(renderType).join(" | "));
  }
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "an array";
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  if (tag.endsWith("Array")) return tag;
  return typeof value;
}
