import type { FunctionReturnType } from "convex/server";

import type { api } from "@/convex/_generated/api";

/**
 * Benchmarks a model needs for a rank. Two is low on purpose, so that a model
 * gets one soon: the speed is then their mean, and one odd computer moves it.
 */
export const ENOUGH_TO_RANK = 2;
/** Uses behind a typical speed. More than a rank takes, because every use has another prompt. The store publishes no typical speed below it. */
export const ENOUGH_USES = 5;
/** Loads or runs behind a failure count. The store publishes none below it. */
export const ENOUGH_LOADS = 20;

/**
 * Two medians this close are not put in order. Repeats of one benchmark on one
 * unchanged laptop differed by up to a quarter, so a smaller gap can be noise.
 * The spread of the stored runs can't stand in for it: runs of one session agree
 * with each other and still differ from the next session's.
 */
export const TOO_CLOSE = 1.25;

/** A model sinks when its runs don't show that it works at least this often. */
export const RELIABLE = 0.8;

export type Board = FunctionReturnType<typeof api.leaderboard.forGroup>;
export type Measured = Board["models"][number];
type Speeds = Measured["standard"][number];

export interface Reliability {
  worked: number;
  total: number;
  of: "loads" | "runs";
  /** The share that works, at the least, with 95% confidence. */
  atLeast: number;
}

export type Standing =
  /** `first` and `last` are the best and worst place it can hold: they differ when others are too close to call. */
  | { kind: "ranked"; first: number; last: number }
  | { kind: "too-few-runs" }
  | { kind: "unreliable" };

export interface Row {
  model: Measured;
  /** Its standard runs of the ranking's workload, or null when there are none. */
  speeds: Speeds | null;
  reliability: Reliability | null;
  standing: Standing;
}

export interface Ranking {
  /** The one version of each that every number in `rows` comes from. */
  transformers: string | null;
  workload: Speeds["workload"] | null;
  rows: Row[];
  /** Results left out because only an older transformers.js has them. */
  outdated: number;
}

/** The highest version by its numbers, so v10 comes after v9. */
export function newest<T extends string>(versions: T[]): T | null {
  const numbers = (version: string) => (version.match(/\d+/g) ?? []).map(Number);
  const compare = (a: string, b: string) => {
    const [x, y] = [numbers(a), numbers(b)];
    const at = x.findIndex((n, i) => n !== y[i]);
    return at === -1 ? 0 : x[at] - (y[at] ?? 0);
  };
  return versions.reduce<T | null>((best, version) => (best === null || compare(version, best) > 0 ? version : best), null);
}

/** The Wilson score interval's lower bound, one-sided at 95%: 18 of 20 says less than 180 of 200. */
export function wilsonLowerBound(worked: number, total: number): number {
  const z = 1.645;
  const share = worked / total;
  const spread = z * Math.sqrt((share * (1 - share)) / total + (z * z) / (4 * total * total));
  return (share + (z * z) / (2 * total) - spread) / (1 + (z * z) / total);
}

/** The weaker of its loads and its runs, because a model can load every time and then fail. */
function reliabilityOf({ loads, loadFailures, runs, runFailures }: Measured): Reliability | null {
  const rate = (of: Reliability["of"], total: number, failures: number): Reliability => ({
    of,
    total,
    worked: total - failures,
    atLeast: wilsonLowerBound(total - failures, total),
  });
  const loading = loadFailures === null ? null : rate("loads", loads, loadFailures);
  const running = runFailures === null ? null : rate("runs", runs, runFailures);
  if (!loading || !running) return loading ?? running;
  return running.atLeast < loading.atLeast ? running : loading;
}

/** Most certain to work first. One without enough loads comes last. */
const byReliability = (a: Row, b: Row) => (b.reliability?.atLeast ?? 0) - (a.reliability?.atLeast ?? 0) || a.model.modelId.localeCompare(b.model.modelId);

/**
 * The leaderboard of one task on one GPU group. `better` says whether a higher
 * speed number is faster (tokens per second) or a lower one (milliseconds).
 */
export function rankModels({ models }: Pick<Board, "models">, better: "higher" | "lower"): Ranking {
  const transformers = newest(models.map((model) => model.transformers));
  const current = models.filter((model) => model.transformers === transformers);
  const workload = newest(current.flatMap((model) => model.standard.map((speeds) => speeds.workload)));

  const measured = current.map((model) => ({
    model,
    speeds: model.standard.find((speeds) => speeds.workload === workload) ?? null,
    reliability: reliabilityOf(model),
  }));
  const isUnreliable = ({ reliability }: (typeof measured)[number]) => reliability !== null && reliability.atLeast < RELIABLE;

  const unreliable: Row[] = measured.filter(isUnreliable).map((row) => ({ ...row, standing: { kind: "unreliable" } }));
  const reliable = measured.filter((row) => !isUnreliable(row));
  /** The speed it competes with. The first benchmark's is shown, but doesn't compete. */
  const rankedSpeed = ({ speeds }: (typeof measured)[number]) => (speeds && speeds.runs >= ENOUGH_TO_RANK ? speeds.speed : null);
  const unranked: Row[] = reliable.filter((row) => !rankedSpeed(row)).map((row) => ({ ...row, standing: { kind: "too-few-runs" } }));

  const contenders = reliable.flatMap((row) => {
    const speed = rankedSpeed(row);
    return speed ? [{ row, speed }] : [];
  });
  const clearlyFaster = (a: number, b: number) => (better === "higher" ? a / b : b / a) > TOO_CLOSE;
  const ranked = contenders.map(({ row, speed }) => {
    const first = 1 + contenders.filter((other) => clearlyFaster(other.speed, speed)).length;
    const last = contenders.length - contenders.filter((other) => clearlyFaster(speed, other.speed)).length;
    return { ...row, standing: { kind: "ranked" as const, first, last } };
  });

  return {
    transformers,
    workload,
    outdated: models.length - current.length,
    rows: [
      ...ranked.sort((a, b) => a.standing.first - b.standing.first || a.standing.last - b.standing.last || byReliability(a, b)),
      ...unranked.sort((a, b) => (b.speeds?.runs ?? 0) - (a.speeds?.runs ?? 0) || byReliability(a, b)),
      ...unreliable.sort(byReliability),
    ],
  };
}
