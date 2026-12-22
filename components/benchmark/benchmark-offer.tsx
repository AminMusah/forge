"use client";

import * as React from "react";
import { Xmark } from "reicon-react";

import { Button } from "@/components/ui/button";
import { closeBenchmarkOffer, useBenchmarkOffered } from "@/hooks/use-benchmark-offer-store";
import { useModal } from "@/hooks/use-modal-store";
import { markBenchmarkOffered, useModel } from "@/hooks/use-model-store";
import { canBenchmark } from "@/lib/benchmark/workloads";
import type { Model } from "@/lib/types";

/** Offers a model's benchmark once, after its first load on this device. Later it is in the model menu. */
export function BenchmarkOffer({ modelId }: { modelId: string | undefined }) {
  const model = useModel(modelId);
  const offered = useBenchmarkOffered(modelId);
  return <div aria-live="polite">{offered && model && canBenchmark(model) && <Offer key={model.id} model={model} />}</div>;
}

function Offer({ model }: { model: Model }) {
  const { onOpen } = useModal();
  React.useEffect(() => markBenchmarkOffered(model.id), [model.id]);

  return (
    <section aria-label="Benchmark offer" className="mb-stack-xs flex flex-wrap items-center gap-stack-xs rounded-lg border border-dashed px-3 py-stack-xs">
      <p className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{model.name} is loaded.</span> See how fast it runs on this device.
      </p>
      <Button size="sm" variant="outline" onClick={() => onOpen("benchmark", { model })}>
        Benchmark on my device
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={() => closeBenchmarkOffer(model.id)}>
        <Xmark />
      </Button>
    </section>
  );
}
