"use client";

import * as React from "react";
import Link from "next/link";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useModal } from "@/hooks/use-modal-store";
import { gpuName, type Gpu } from "@/lib/benchmark/gpu-group";
import { canBenchmark } from "@/lib/benchmark/workloads";
import { defaultModels } from "@/lib/models";
import { taskLabel, type HfTask } from "@/lib/tasks";

function Message({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="flex flex-col items-start gap-stack-xs rounded-lg border border-dashed p-stack-md">
      <h2 className="text-sm font-medium">{title}</h2>
      <p className="text-sm text-muted-foreground">{children}</p>
      {actions && <div className="flex flex-wrap gap-stack-xs pt-stack-2xs">{actions}</div>}
    </section>
  );
}

const FindModel = ({ task }: { task?: HfTask }) => (
  <Button size="lg" variant="outline" nativeButton={false} render={<Link href={task ? `/models?task=${task}` : "/models"} />}>
    Find a model
  </Button>
);

/** A Forge without a store: a fork, or a copy on someone's own computer. */
export function NoStore() {
  return (
    <Message title="No results here" actions={<FindModel />}>
      This Forge has no benchmark store, so it has nothing to compare. You can still measure a model on your own device:
      open it, then choose Benchmark on my device in the model menu. The README says how to set up a store.
    </Message>
  );
}

export function Loading({ offline }: { offline: boolean }) {
  return (
    <Stack gap="xs">
      <p role="status" className="text-sm text-muted-foreground">
        {offline ? "Can't reach the benchmark store. Trying again." : "Loading results…"}
      </p>
      {!offline && Array.from({ length: 4 }, (_, row) => <Skeleton key={row} aria-hidden className="h-12 w-full" />)}
    </Stack>
  );
}

export function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <Message
      title="The results couldn't be read"
      actions={
        <Button size="lg" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      The benchmark store answered with an error. Your own models still work.
    </Message>
  );
}

export function NoMatch({ onClear }: { onClear: () => void }) {
  return (
    <Message
      title="No results match these filters"
      actions={
        <Button size="lg" variant="outline" onClick={onClear}>
          Clear filters
        </Button>
      }
    >
      Nothing was measured with this browser and system on this GPU group.
    </Message>
  );
}

/** A group nobody has measured. In the visitor's own, a benchmark can be the first. */
export function EmptyGroup({ task, gpu, isOwn, onOwn }: { task: HfTask; gpu: Gpu; isOwn: boolean; onOwn: () => void }) {
  const { onOpen } = useModal();
  const model = defaultModels.find((model) => model.task === task && canBenchmark(model));
  const title = `No ${taskLabel(task)} results on ${gpuName(gpu)} yet`;

  if (!isOwn) {
    return (
      <Message
        title={title}
        actions={
          <Button size="lg" variant="outline" onClick={onOwn}>
            Show my GPU group
          </Button>
        }
      >
        Pick another GPU group or task above.
      </Message>
    );
  }
  if (!gpu) {
    return (
      <Message title={title}>
        This browser has no WebGPU, which Forge needs to run most models. Pick a GPU group above to see its results.
      </Message>
    );
  }
  return (
    <Message
      title={title}
      actions={
        <>
          {model && (
            <Button size="lg" onClick={() => onOpen("benchmark", { model })}>
              Benchmark {model.name}
            </Button>
          )}
          <FindModel task={task} />
        </>
      }
    >
      This is your GPU group. Benchmark a model to add the first result, or pick another group above.
    </Message>
  );
}
