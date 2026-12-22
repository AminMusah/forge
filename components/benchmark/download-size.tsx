"use client";

import * as React from "react";

import { DEFAULT_DTYPE, downloadState, formatBytes, loadSpecFor, type Dtype } from "@/lib/browser-models";
import { useLatestRun } from "@/lib/lifetime";
import { isGalleryModel } from "@/lib/models";
import type { Model } from "@/lib/types";

/** What a model downloads at `dtype`. Curated models have it written down; any other costs requests, so it waits until it is on screen. */
export function DownloadSize({ model, dtype }: { model: Model; dtype: Dtype }) {
  const known = isGalleryModel(model) && (model.dtype ?? DEFAULT_DTYPE) === dtype ? model.downloadBytes : null;
  const { id, task } = model;
  const spec = React.useMemo(() => loadSpecFor({ id, task }, dtype), [id, task, dtype]);
  const [found, setFound] = React.useState<number | "unknown" | null>(null);
  const { start, stop } = useLatestRun((signal, target: typeof spec) => downloadState(target, signal), {
    onResult: ({ bytes }) => setFound(bytes || "unknown"),
    onError: () => setFound("unknown"),
  });

  const ref = React.useRef<HTMLSpanElement>(null);
  React.useEffect(() => {
    if (known !== null || !ref.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      start(spec);
    });
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [known, spec, start, stop]);

  const bytes = known ?? found;
  return <span ref={ref}>{bytes === null ? "checking size" : bytes === "unknown" ? "size unknown" : `${formatBytes(bytes)} download`}</span>;
}
