import assert from "node:assert/strict";
import { test } from "node:test";

import { importApp } from "./harness.mjs";

const { newest, rankModels, wilsonLowerBound } = await importApp("lib/benchmark/ranking.ts");
const { gpuGroup, gpuOf } = await importApp("lib/benchmark/gpu-group.ts");

/** What forGroup returns for one model. `runs` standard runs at `speed`, and loads as [total, failures]. */
const model = (modelId, speed, { runs = 5, loads = [0, 0], tries = [0, 0], transformers = "4.2.0", workload = "chat-v1", ...rest } = {}) => ({
  modelId,
  dtype: "q4",
  device: "webgpu",
  transformers,
  loads: loads[0],
  loadFailures: loads[0] >= 20 ? loads[1] : null,
  runs: tries[0],
  runFailures: tries[0] >= 20 ? tries[1] : null,
  typical: null,
  standard: runs ? [{ workload, runs, speed, ttftMs: null, prefillTokensPerSecond: null }] : [],
  ...rest,
});
const places = (models, better = "higher") =>
  rankModels({ models }, better).rows.map(({ model, standing }) => [model.modelId, standing.kind === "ranked" ? `${standing.first}-${standing.last}` : standing.kind]);

test("clearly different speeds are ranked fastest first, in either unit", () => {
  const models = [model("b", 20), model("c", 10), model("a", 40)];
  assert.deepEqual(places(models), [["a", "1-1"], ["b", "2-2"], ["c", "3-3"]]);
  assert.deepEqual(places(models, "lower"), [["c", "1-1"], ["b", "2-2"], ["a", "3-3"]]);
});

test("two models within 25% of each other always share a place", () => {
  assert.deepEqual(places([model("a", 20), model("b", 17), model("c", 14), model("d", 5)]), [["a", "1-2"], ["b", "1-3"], ["c", "2-3"], ["d", "4-4"]]);

  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 200; round++) {
    const speeds = Array.from({ length: 12 }, () => 5 * 8 ** random());
    for (const better of ["higher", "lower"]) {
      const { rows } = rankModels({ models: speeds.map((speed, i) => model(`m${i}`, speed)) }, better);
      for (const a of rows) {
        for (const b of rows) {
          const [x, y] = [a.speeds.speed, b.speeds.speed];
          const overlap = a.standing.first <= b.standing.last && b.standing.first <= a.standing.last;
          if (Math.max(x, y) / Math.min(x, y) <= 1.25) assert.ok(overlap, `${x} and ${y} look ordered`);
          else if (better === "higher" ? x > y : x < y) assert.ok(a.standing.first <= b.standing.first && a.standing.last <= b.standing.last, "a clearly faster model has a worse place");
        }
      }
    }
  }
});

test("models on the same places are listed most reliable first", () => {
  assert.deepEqual(places([model("unknown", 20), model("some", 20, { loads: [30, 1] }), model("most", 19, { loads: [300, 1] })]).map(([id]) => id), ["most", "some", "unknown"]);
});

test("one standard run shows its speed but gets no place, and takes nobody's", () => {
  const { rows } = rankModels({ models: [model("one", 90, { runs: 1 }), model("none", 90, { runs: 0 }), model("two", 10, { runs: 2 })] }, "higher");
  assert.deepEqual(rows.map((row) => [row.model.modelId, row.standing.kind, row.speeds?.speed]), [["two", "ranked", 10], ["one", "too-few-runs", 90], ["none", "too-few-runs", undefined]]);
  assert.equal(rows[0].standing.first, 1);
});

test("a model not shown to work 80% of the time sinks below every other and takes nobody's place", () => {
  const board = [model("fast", 90, { loads: [25, 11] }), model("slow", 10), model("new", 50, { runs: 1 }), model("worse", 90, { loads: [25, 20] })];
  assert.deepEqual(places(board), [["slow", "1-1"], ["new", "too-few-runs"], ["fast", "unreliable"], ["worse", "unreliable"]]);
  assert.equal(places([model("one-in-twenty", 10, { loads: [20, 1] })])[0][1], "1-1");
  assert.equal(places([model("two-in-twenty", 10, { loads: [20, 2] })])[0][1], "unreliable", "90% of 20 could still be 75%");
  assert.equal(places([model("same-share", 10, { loads: [200, 20] })])[0][1], "1-1", "90% of 200 could not");
  assert.equal(places([model("nineteen", 10, { loads: [19, 19] })])[0][1], "1-1", "19 loads say nothing yet");
});

test("a model that loads every time and then fails is unreliable", () => {
  const [{ reliability, standing }] = rankModels({ models: [model("traps", 10, { loads: [40, 0], tries: [40, 30] })] }, "higher").rows;
  assert.equal(standing.kind, "unreliable");
  assert.deepEqual([reliability.of, reliability.worked, reliability.total], ["runs", 10, 40]);
});

test("runs alone can show that a model is unreliable, because a failed run doesn't say it loaded", () => {
  const [{ reliability, standing }] = rankModels({ models: [model("hangs", 10, { runs: 0, loads: [3, 0], tries: [25, 25] })] }, "higher").rows;
  assert.equal(standing.kind, "unreliable");
  assert.deepEqual([reliability.of, reliability.worked, reliability.total], ["runs", 0, 25]);
});

test("the Wilson lower bound is the share the count is 1.645 standard errors above", () => {
  for (const [worked, total] of [[20, 20], [19, 20], [14, 25], [990, 1000]]) {
    const share = wilsonLowerBound(worked, total);
    const errors = (worked / total - share) / Math.sqrt((share * (1 - share)) / total);
    assert.ok(Math.abs(errors - 1.645) < 1e-9, `${worked} of ${total}: ${errors}`);
  }
  assert.ok(Math.abs(wilsonLowerBound(0, 20)) < 1e-9);
});

test("only the newest transformers.js counts, then its newest workload", () => {
  const { rows, transformers, workload, outdated } = rankModels(
    {
      models: [
        model("old-library", 90, { transformers: "4.9.0", workload: "chat-v3" }),
        model("both", 80, { transformers: "4.9.0" }),
        model("both", 30, { transformers: "4.10.0", workload: "chat-v10" }),
        model("old-work", 90, { transformers: "4.10.0", workload: "chat-v9" }),
      ],
    },
    "higher"
  );
  assert.deepEqual([transformers, workload, outdated], ["4.10.0", "chat-v10", 2]);
  assert.deepEqual(rows.map((row) => [row.model.modelId, row.standing.kind, row.speeds?.speed]), [["both", "ranked", 30], ["old-work", "too-few-runs", undefined]]);
  assert.equal(newest([]), null);
  assert.deepEqual(rankModels({ models: [] }, "higher").rows, []);
});

test("a GPU group's name turns back into its GPU", () => {
  for (const gpu of [null, { vendor: "intel", architecture: "gen-12lp" }, { vendor: "apple", architecture: null }, { vendor: null, architecture: null }]) {
    assert.deepEqual(gpuOf(gpuGroup(gpu)), gpu);
  }
});
