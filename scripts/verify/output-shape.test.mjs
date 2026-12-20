import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { array, checkShape, nullable, number, object, renderShape, rule, string, typed } = await importApp("lib/output-shape.ts");
const { taskDescriptors } = await importApp("lib/playground/descriptors.ts");

const ranked = rule(array(object({ label: string(), score: number() })), "highest score first", (v) =>
  v.every((x, i) => i === 0 || v[i - 1].score >= x.score)
);

test("a rule's words are the prompt's prose and the check's message", () => {
  assert.equal(renderShape(ranked), "Array<{ label: string; score: number }> /* highest score first */");
  assert.deepEqual(checkShape(ranked, [{ label: "a", score: 0.1 }, { label: "b", score: 0.9 }]), ["output: highest score first"]);
  assert.deepEqual(checkShape(ranked, [{ label: "a", score: 0.9, extra: true }]), []);
});

test("problems name the path and what was there instead", () => {
  assert.deepEqual(checkShape(ranked, { label: "a" }), ["output: expected an array, got object"]);
  assert.deepEqual(checkShape(ranked, [{ label: "a", score: "high" }]), ["output[0].score: expected number, got string"]);
  assert.deepEqual(checkShape(number(), Number.NaN), ["output: expected number, got number"]);
});

test("typed arrays match by tag, so ones from another realm still count", () => {
  const mask = object({ data: typed("Uint8ClampedArray") });
  assert.deepEqual(checkShape(mask, { data: new Uint8ClampedArray(4) }), []);
  assert.deepEqual(checkShape(mask, { data: new Uint8Array(4) }), ["output.data: expected Uint8ClampedArray, got Uint8Array"]);
  assert.deepEqual(checkShape(mask, { data: [1, 2] }), ["output.data: expected Uint8ClampedArray, got an array"]);
});

test("nullable accepts null and renders as a union", () => {
  assert.equal(renderShape(nullable(number())), "number | null");
  assert.deepEqual(checkShape(nullable(number()), null), []);
  assert.deepEqual(checkShape(nullable(number()), "x"), ["output: expected number | null, got string"]);
});

test("every playground descriptor carries a Shape", () => {
  for (const [task, descriptor] of Object.entries(taskDescriptors)) {
    assert.ok(descriptor.shape?.kind, `${task} has no shape`);
    assert.ok(renderShape(descriptor.shape).length > 0, `${task} renders to nothing`);
  }
});

test("background removal's Shape rejects the bare image 12d5aab re-wrapped", () => {
  const shape = taskDescriptors["background-removal"].shape;
  const cutout = { data: new Uint8ClampedArray(2 * 2 * 4), width: 2, height: 2, channels: 4 };
  assert.deepEqual(checkShape(shape, [cutout]), []);
  assert.deepEqual(checkShape(shape, cutout), ["output: expected an array, got object"]);
});
