"use client";

import * as React from "react";

import { DownloadSize } from "@/components/benchmark/download-size";
import { Button } from "@/components/ui/button";
import { useOwnBenchmark } from "@/hooks/use-own-benchmark-store";
import { useOpenModel } from "@/hooks/use-open-model";
import { duration, rate } from "@/lib/benchmark/format";
import { gpuName, type Gpu } from "@/lib/benchmark/gpu-group";
import { ENOUGH_LOADS, ENOUGH_TO_RANK, ENOUGH_USES, rankModels, type Board, type Measured, type Row } from "@/lib/benchmark/ranking";
import { workloadFor } from "@/lib/benchmark/workloads";
import { DEFAULT_DTYPE, type Dtype } from "@/lib/browser-models";
import { useHasWebGPU } from "@/lib/client-env";
import { defaultModels } from "@/lib/models";
import { openLabel, taskLabel, taskSpec, type HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/** Columns that need a wide table. A narrow one has the same values in a row under the model's. */
const WIDE = "hidden @3xl:table-cell";

interface Column {
  name: string;
  /** The header's second line. */
  note: string;
  cell: (row: Row) => React.ReactNode;
}

function Value({ children, count }: { children: React.ReactNode; count: React.ReactNode }) {
  return (
    <>
      <span className="font-medium tabular-nums">{children}</span>{" "}
      <span className="text-xs whitespace-nowrap text-muted-foreground">{count}</span>
    </>
  );
}

/** Why a value isn't there. */
const Missing = ({ children }: { children: React.ReactNode }) => <span className="text-xs text-muted-foreground">{children}</span>;

/** Only a benchmark ranks a model, so an ordinary use never shares its word. */
const counted = (count: number, noun: "benchmark" | "more benchmark" | "use" | "load") => `${count.toLocaleString("en")} ${noun}${count === 1 ? "" : "s"}`;

function columnsFor(task: HfTask): { speed: Column; others: Column[] } {
  const isChat = taskSpec(task).surface === "chat";
  const show = isChat ? rate : duration;
  const hasStandardRun = workloadFor(task) !== null;

  const measured = (value: (speeds: NonNullable<Row["speeds"]>) => number | null, format: (value: number) => string) =>
    function MeasuredCell({ speeds }: Row) {
      const shown = speeds && value(speeds);
      const soFar = `${speeds?.runs ?? 0} of ${ENOUGH_TO_RANK} benchmarks`;
      if (shown) return <Value count={speeds.runs < ENOUGH_TO_RANK ? soFar : counted(speeds.runs, "benchmark")}>{format(shown)}</Value>;
      return <Missing>{hasStandardRun ? soFar : "No benchmark"}</Missing>;
    };
  /** A second number of the same benchmarks, whose count the speed already gives. */
  const alsoMeasured = (value: (speeds: NonNullable<Row["speeds"]>) => number | null, format: (value: number) => string) =>
    function AlsoMeasuredCell({ speeds }: Row) {
      const shown = speeds && value(speeds);
      return shown ? <span className="font-medium tabular-nums">{format(shown)}</span> : <Missing>Not yet</Missing>;
    };

  const typical: Column = {
    name: "Real use",
    note: "typical, not ranked",
    cell: ({ model: { typical } }) => {
      if (!typical?.tries) return <Missing>No uses yet</Missing>;
      // Past five uses, fewer than five had a speed, and "6 of 5 uses" would explain nothing.
      if (!typical.speed) return <Missing>{typical.tries < ENOUGH_USES ? `${typical.tries} of ${ENOUGH_USES} uses` : `${typical.runs} of ${ENOUGH_USES} timed`}</Missing>;
      return <Value count={counted(typical.runs, "use")}>{show(typical.speed)}</Value>;
    },
  };
  const reliability: Column = {
    name: "Works",
    note: "how often",
    cell: ({ reliability, model }) => {
      if (!reliability) return <Missing>{model.runs > model.loads ? `${model.runs} of ${ENOUGH_LOADS} tries` : `${model.loads} of ${ENOUGH_LOADS} loads`}</Missing>;
      const { worked, total, of } = reliability;
      // Rounded down: 199 of 200 is not "100%".
      return <Value count={of === "loads" ? `of ${counted(total, "load")}` : `of ${total.toLocaleString("en")} tries`}>{Math.floor((100 * worked) / total)}%</Value>;
    },
  };

  if (!isChat) return { speed: { name: "One run", note: "median time", cell: measured((s) => s.speed, duration) }, others: [typical, reliability] };
  return {
    speed: { name: "Writes", note: "tokens/s", cell: measured((s) => s.speed, rate) },
    others: [
      { name: "Reads", note: "tokens/s", cell: alsoMeasured((s) => s.prefillTokensPerSecond, rate) },
      { name: "First token", note: "wait", cell: alsoMeasured((s) => s.ttftMs, duration) },
      typical,
      reliability,
    ],
  };
}

function Rank({ standing, speeds, hasStandardRun }: Row & { hasStandardRun: boolean }) {
  if (standing.kind === "too-few-runs" && hasStandardRun) {
    return <Missing>{counted(ENOUGH_TO_RANK - (speeds?.runs ?? 0), "more benchmark")} to rank</Missing>;
  }
  if (standing.kind !== "ranked") return <Missing>Not ranked</Missing>;
  const { first, last } = standing;
  if (first === last) return <span className="font-medium tabular-nums">{first}</span>;
  return (
    <span className="font-medium whitespace-nowrap tabular-nums">
      <span aria-hidden>
        {first}–{last}
      </span>
      <span className="sr-only">
        {first} to {last}
      </span>
    </span>
  );
}

/** The model a row opens, and the quantization the row measured. */
function measuredModel(task: HfTask, { modelId, dtype }: Measured): { model: Model; dtype: Dtype } {
  // Of a model with one quantization per graph, this is the one people pick (dtypePlan in lib/tasks.ts).
  const chosen = typeof dtype === "string" ? dtype : dtype.decoder_model_merged;
  const curated = defaultModels.find((model) => model.id === modelId && model.runtime === "browser");
  const [owner, name] = modelId.split("/");
  return { model: curated ?? { id: modelId, name, description: owner, task, runtime: "browser", dtype: chosen }, dtype: chosen };
}

/** What this browser measured under the same conditions as the row. It counts for nothing there. */
function Yours({ measured, task, gpu, workload }: { measured: Measured; task: HfTask; gpu: Gpu; workload: string }) {
  const speed = useOwnBenchmark({ ...measured, task, gpu, workload });
  if (speed === undefined) return null;
  return <span className="block text-xs">Yours: {taskSpec(task).surface === "chat" ? `${rate(speed)} tokens/s` : duration(speed)}</span>;
}

/** A model's row, and on a narrow table a second one with what the first has no room for. */
function ModelRows({
  row,
  task,
  gpu,
  workload,
  speed,
  others,
  onOpen,
}: {
  row: Row;
  task: HfTask;
  gpu: Gpu;
  /** The standard run the table compares, or null when the task has none. */
  workload: string | null;
  speed: Column;
  others: Column[];
  /** Null when this browser can't open models. */
  onOpen: ((model: Model) => void) | null;
}) {
  const { model: measured, standing } = row;
  const { model, dtype } = measuredModel(task, measured);
  const opensAt = model.dtype ?? DEFAULT_DTYPE;
  const open = (
    <>
      <Button size="lg" variant="outline" disabled={!onOpen} aria-label={`${openLabel(task)}: ${measured.modelId}`} onClick={() => onOpen?.(model)}>
        {openLabel(task)}
      </Button>
      {opensAt !== dtype && <span className="block text-xs text-muted-foreground">Opens at {opensAt}</span>}
    </>
  );

  return (
    <>
      <tr className="align-top @3xl:border-b">
        <td className="py-stack-sm pr-2">
          <Rank {...row} hasStandardRun={workload !== null} />
        </td>
        <th scope="row" className="py-stack-sm pr-4 font-normal">
          <span className="block font-medium wrap-anywhere">{measured.modelId}</span>
          <span className="block text-xs text-muted-foreground">
            {dtype} · {measured.device === "webgpu" ? "WebGPU" : "CPU"} · <DownloadSize model={model} dtype={dtype} />
          </span>
          {workload && <Yours measured={measured} task={task} gpu={gpu} workload={workload} />}
          {standing.kind === "unreliable" && (
            <span className="mt-1 inline-flex h-5 items-center rounded-full border border-destructive/40 px-2 text-xs text-destructive">
              Low reliability
            </span>
          )}
        </th>
        <td className="py-stack-sm @3xl:pr-4 @3xl:whitespace-nowrap">{speed.cell(row)}</td>
        {others.map((column) => (
          <td key={column.name} className={`${WIDE} py-stack-sm pr-4`}>
            {column.cell(row)}
          </td>
        ))}
        <td className={`${WIDE} py-stack-sm`}>{open}</td>
      </tr>
      <tr className="border-b @3xl:hidden">
        <td colSpan={3} className="pb-stack-sm">
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
            {others.map((column) => (
              <React.Fragment key={column.name}>
                <dt className="text-xs text-muted-foreground">
                  {column.name}, {column.note}
                </dt>
                <dd className="text-right">{column.cell(row)}</dd>
              </React.Fragment>
            ))}
          </dl>
          <div className="pt-stack-xs">{open}</div>
        </td>
      </tr>
    </>
  );
}

export function LeaderboardTable({ board, task, gpu }: { board: Board; task: HfTask; gpu: Gpu }) {
  const { speed, others } = columnsFor(task);
  const isChat = taskSpec(task).surface === "chat";
  const ranking = rankModels(board, isChat ? "higher" : "lower");
  const workload = ranking.workload ?? workloadFor(task)?.workload ?? null;
  const openModel = useOpenModel();
  const canOpen = useHasWebGPU() !== false;

  return (
    <div className="@container flex flex-col gap-stack-lg">
      {!canOpen && <p className="text-sm text-muted-foreground">This browser has no WebGPU, so you can&apos;t open these models here.</p>}
      <table className="w-full text-left text-sm">
        <caption className="sr-only">
          {taskLabel(task)} models on {gpuName(gpu)}, best rank first
        </caption>
        <thead className="border-b text-xs text-muted-foreground">
          <tr className="align-bottom">
            <th scope="col" className="w-20 pr-2 pb-stack-xs font-medium">
              Rank
            </th>
            <th scope="col" className="pr-4 pb-stack-xs font-medium">
              Model
            </th>
            {[speed, ...others].map((column) => (
              <th key={column.name} scope="col" className={column === speed ? "w-28 pb-stack-xs font-medium @3xl:w-auto @3xl:pr-4" : `${WIDE} pr-4 pb-stack-xs font-medium`}>
                <span className="block text-foreground">{column.name}</span>
                <span className="block font-normal @3xl:whitespace-nowrap">{column.note}</span>
              </th>
            ))}
            <th scope="col" className={`${WIDE} pb-stack-xs`}>
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {ranking.rows.map((row) => (
            <ModelRows
              key={JSON.stringify([row.model.modelId, row.model.dtype, row.model.device])}
              row={row}
              task={task}
              gpu={gpu}
              workload={workload}
              speed={speed}
              others={others}
              onOpen={canOpen ? openModel : null}
            />
          ))}
        </tbody>
      </table>
      <Legend task={task} isChat={isChat} ranking={ranking} complete={board.complete} />
    </div>
  );
}

function Legend({ task, isChat, ranking, complete }: { task: HfTask; isChat: boolean; ranking: ReturnType<typeof rankModels>; complete: boolean }) {
  const { transformers, workload, outdated } = ranking;
  return (
    <section aria-labelledby="how-to-read" className="flex max-w-3xl flex-col gap-stack-xs text-sm text-muted-foreground">
      <h2 id="how-to-read" className="font-medium text-foreground">
        How to read this
      </h2>
      {isChat && <p>Writes is the speed of the reply, and what the rank goes by. Reads is the speed through your prompt. First token is the wait before the reply starts.</p>}
      {workloadFor(task) ? (
        <p>
          Ranks come only from Benchmark on my device, which gives every model the same input. A model needs{" "}
          {ENOUGH_TO_RANK} benchmarks to get one, and each browser can share one a day per model. Using a model never changes
          its rank: that counts as real use, the middle speed on whatever each model was given. Real use leaves out the
          first use after a model loads, which is always slow. Yours is
          your last benchmark of that model, kept in this browser only.
        </p>
      ) : (
        <p>No one input works for every model of this task, so it has no benchmark and nothing here is ranked.</p>
      )}
      <p>A rank like 1–3 means too close to call: speeds within 25% of each other aren&apos;t put in order, because repeats on one laptop differed by up to that much.</p>
      <p>The small numbers count benchmarks, uses or loads. Several can come from the same computer, so treat a low count as a hint.</p>
      <p>
        Works is the share of loads that succeeded, or of tries (uses and benchmarks) when those fail more often. It takes{" "}
        {ENOUGH_LOADS} loads or tries to show. Low reliability means the counts don&apos;t yet show that the model works at least 80% of the time. Those models are listed last,
        without a rank.
      </p>
      <p>
        Every number is from transformers.js {transformers}
        {workload && ` and the ${workload} benchmark`}.{outdated > 0 && ` ${outdated === 1 ? "One result" : `${outdated} results`} from older versions ${outdated === 1 ? "is" : "are"} left out.`}
        {!complete && " This group has more results than fit here, so the least measured are left out."}
      </p>
    </section>
  );
}
