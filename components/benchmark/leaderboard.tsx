"use client";

import * as React from "react";
import { ConvexProvider, useConvexConnectionState, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ChevronDown } from "reicon-react";

import { EmptyGroup, Failed, Loading, NoMatch } from "@/components/benchmark/leaderboard-states";
import { LeaderboardTable } from "@/components/benchmark/leaderboard-table";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { api } from "@/convex/_generated/api";
import { useConvexClient } from "@/hooks/use-convex-client";
import { gpuGroup, gpuName, gpuOf, type Gpu } from "@/lib/benchmark/gpu-group";
import type { Board } from "@/lib/benchmark/ranking";
import { recordedGpu, type RunRecord } from "@/lib/browser-models/run-record";
import { useWebGPUAdapter } from "@/lib/client-env";
import { defaultChatModel } from "@/lib/models";
import { hfTasks, taskLabel, taskSpec, type HfTask } from "@/lib/tasks";

const TASKS = hfTasks.filter((task) => taskSpec(task).surface !== null);

const ENGINES: Record<RunRecord["engine"], string> = {
  blink: "Chrome and Edge",
  gecko: "Firefox",
  webkit: "Safari",
  other: "Other browsers",
};

const SYSTEMS: Record<RunRecord["os"], string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
  chromeos: "ChromeOS",
  other: "Other systems",
};

interface Option<T extends string> {
  value: T;
  label: string;
}

/** The dropdown's value for "don't filter". */
const ANY = "any";
type Engine = RunRecord["engine"] | typeof ANY;
type System = RunRecord["os"] | typeof ANY;

const optionsOf = <T extends string>(names: Record<T, string>, any: string): Option<T | typeof ANY>[] => [
  { value: ANY, label: any },
  ...(Object.keys(names) as T[]).map((value) => ({ value, label: names[value] })),
];

/** `task` comes from the address, so an unknown one falls back. */
export function Leaderboard({ url, task }: { url: string; task?: string | string[] }) {
  const client = useConvexClient(url);
  const initial = TASKS.find((known) => known === task) ?? defaultChatModel.task;
  if (!client) return <Loading offline={false} />;
  return (
    <ConvexProvider client={client}>
      <Explorer initialTask={initial} />
    </ConvexProvider>
  );
}

type Groups = FunctionReturnType<typeof api.leaderboard.groups>;

function Explorer({ initialTask }: { initialTask: HfTask }) {
  const adapter = useWebGPUAdapter();
  const [task, setTask] = React.useState(initialTask);
  /** A group picked by hand. Until then it is the visitor's own. */
  const [picked, setPicked] = React.useState<string>();
  const [engine, setEngine] = React.useState<Engine>(ANY);
  const [os, setOs] = React.useState<System>(ANY);
  const [attempt, setAttempt] = React.useState(0);

  const queries = React.useMemo(() => ({ groups: { query: api.leaderboard.groups, args: { task } } }), [task]);
  // An Error or a wait leaves the picker with the visitor's group; the table below says what is wrong.
  const { groups } = useQueries(queries) as { groups: Groups | Error | undefined };
  const measured = groups && !(groups instanceof Error) ? groups.groups.map(gpuGroup) : [];

  if (adapter === undefined) return <Loading offline={false} />;
  const own = recordedGpu(adapter);
  const ownGroup = gpuGroup(own);
  const group = picked ?? ownGroup;
  const clear = () => {
    setEngine(ANY);
    setOs(ANY);
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-stack-xs">
        <Picker label="Task" value={task} onChange={setTask} options={TASKS.map((value) => ({ value, label: taskLabel(value) }))} />
        <Picker
          label="GPU group"
          value={group}
          onChange={setPicked}
          options={[...new Set([ownGroup, group, ...measured])].map((value) => ({
            value,
            label: value === ownGroup ? `${gpuName(own)} (yours)` : gpuName(gpuOf(value)),
          }))}
        />
        <Picker label="Browser" value={engine} onChange={setEngine} options={optionsOf(ENGINES, "All browsers")} />
        <Picker label="System" value={os} onChange={setOs} options={optionsOf(SYSTEMS, "All systems")} />
      </div>
      <Results
        // A new key subscribes again, which is what asks a store that failed once more.
        key={attempt}
        task={task}
        group={group}
        engine={engine}
        os={os}
        onRetry={() => setAttempt((n) => n + 1)}
        onClear={clear}
        empty={<EmptyGroup task={task} gpu={gpuOf(group)} isOwn={group === ownGroup} onOwn={() => setPicked(undefined)} />}
      />
    </>
  );
}

function Results({
  task,
  group,
  engine,
  os,
  onRetry,
  onClear,
  empty,
}: {
  task: HfTask;
  group: string;
  engine: Engine;
  os: System;
  onRetry: () => void;
  onClear: () => void;
  empty: React.ReactNode;
}) {
  const queries = React.useMemo(() => {
    const gpu: Gpu = gpuOf(group);
    const filters = { ...(engine !== ANY && { engine }), ...(os !== ANY && { os }) };
    return { board: { query: api.leaderboard.forGroup, args: { task, gpu, ...filters } } };
  }, [task, group, engine, os]);
  const { board } = useQueries(queries) as { board: Board | Error | undefined };
  const { isWebSocketConnected, hasEverConnected, connectionRetries } = useConvexConnectionState();
  const offline = !isWebSocketConnected && (hasEverConnected || connectionRetries > 0);

  if (board instanceof Error) return <Failed onRetry={onRetry} />;
  if (!board) return <Loading offline={offline} />;
  return (
    <>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {offline && "Connection lost. These results may be out of date."}
      </p>
      {board.models.length > 0 ? (
        <LeaderboardTable board={board} task={task} gpu={gpuOf(group)} />
      ) : engine !== ANY || os !== ANY ? (
        <NoMatch onClear={onClear} />
      ) : (
        empty
      )}
    </>
  );
}

function Picker<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: Option<T>[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" className="h-9 max-w-full gap-1 rounded-lg px-3 text-sm font-normal" />}>
        <span className="sr-only">{label}: </span>
        <span className="truncate">{options.find((option) => option.value === value)?.label}</span>
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-72 w-64 overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} closeOnClick>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
