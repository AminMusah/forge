import { checksForFiles } from "./harness.mjs";

/**
 * Which checks a run executes, which it leaves out, and why. Naming a gpu check or the gpu
 * layer asks for the GPU. `changed` lists the changed files when --changed was passed.
 */
export function selectChecks(all, { ids = [], feature, layer, hub = false, gpu = false, changed } = {}) {
  const named = [...new Set(ids)].map((id) => all.find((c) => c.id === id));
  const useGpu = gpu || layer === "gpu" || named.some((c) => c.layer === "gpu");
  const pool = (ids.length ? named : all).filter(
    (c) => (!feature || c.feature === feature) && (!layer || c.layer === layer) && (!hub || c.hub)
  );
  const selected = changed ? checksForFiles(pool, changed) : pool;
  const wantsHub = Boolean(ids.length || layer || hub || changed);

  const skipped = [];
  const runnable = selected.filter((check) => {
    if (check.hub && !wantsHub) skipped.push({ check, why: "hub" });
    else if (check.layer === "gpu" && !useGpu) skipped.push({ check, why: "gpu-not-requested" });
    else return true;
    return false;
  });
  return { named, pool, useGpu, runnable, skipped };
}

/** The selection on a machine where no page gets a WebGPU adapter. */
export function withoutAdapter(selection) {
  const gpuChecks = selection.runnable.filter((c) => c.layer === "gpu");
  return {
    ...selection,
    runnable: selection.runnable.filter((c) => c.layer !== "gpu"),
    skipped: [...selection.skipped, ...gpuChecks.map((check) => ({ check, why: "no-adapter" }))],
  };
}

const FIX = {
  hub: "it downloads from the Hugging Face Hub; name it, or pass --hub",
  "gpu-not-requested": "it needs the GPU; pass --gpu",
  "no-adapter": "this browser has no WebGPU adapter; run node scripts/verify/doctor.mjs",
};

/** Why this selection can't count as a verification, as lines to print. Empty when it can. */
export function unmetRequest({ named, pool, runnable, skipped }) {
  const whySkipped = new Map(skipped.map((s) => [s.check.id, s.why]));
  const problems = named
    .filter((check) => !runnable.includes(check))
    .map((check) => `${check.id} was named but did not run: ${FIX[whySkipped.get(check.id)] ?? "the other options you passed exclude it"}`);
  if (problems.length) return problems;

  const refused = skipped.filter((s) => s.why === "no-adapter" || !runnable.length);
  if (refused.length) return refused.map(({ check, why }) => `${check.id} was selected but did not run: ${FIX[why]}`);
  if (!pool.length) return ["no check matches those options, so nothing ran"];
  return [];
}
