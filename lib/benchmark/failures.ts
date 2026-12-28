import type { FailureCode } from "@/lib/forge-error";

/**
 * What a failed job says about its model.
 *
 * "model": this model doesn't work on this kind of machine, which is what
 * someone choosing one wants to know. A graph over the GPU's limits and a model
 * that doesn't fit in its memory count, because reliability is shown per GPU.
 * So do a GPU that hung under the model and a failure nobody recognised: the run
 * still failed.
 *
 * "circumstances": the model never got a fair try.
 *
 * "elsewhere": a failure of Forge's routes, of a model provider or of a local
 * model's files, which no recorded job meets.
 */
type Verdict = "model" | "circumstances" | "elsewhere";

const VERDICTS: Record<FailureCode, Verdict> = {
  "gpu-limits": "model",
  "gpu-lost": "model",
  "no-architecture": "model",
  "bad-export": "model",
  "out-of-memory": "model",
  "runtime-trap": "model",
  "output-contract": "model",
  unknown: "model",

  "no-webgpu": "circumstances",
  "gpu-withheld": "circumstances",
  "download-failed": "circumstances",
  "unreadable-image": "circumstances",
  "no-speech": "circumstances",

  "edge-rejected": "elsewhere",
  network: "elsewhere",
  "invalid-request": "elsewhere",
  "needs-token": "elsewhere",
  "needs-provider": "elsewhere",
  "allowance-spent": "elsewhere",
  "rate-limited": "elsewhere",
  "no-code": "elsewhere",
  "upstream-failed": "elsewhere",
  "token-rejected": "elsewhere",
  "hf-unreachable": "elsewhere",
  "endpoint-refused": "elsewhere",
  "endpoint-unverified": "elsewhere",
  "local-when-hosted": "elsewhere",
  "local-unreachable": "elsewhere",
  "model-not-installed": "elsewhere",
  "run-refused": "elsewhere",
  // Only a local model meets these, and none of its jobs is recorded.
  "no-space": "elsewhere",
  "unreadable-file": "elsewhere",
  "files-gone": "elsewhere",
  "model-removed": "elsewhere",
};

export const countsAgainstModel = (code: FailureCode) => VERDICTS[code] === "model";

/** Whether the record of a job in the browser can carry `code` at all. */
export const isJobFailure = (code: FailureCode) => VERDICTS[code] !== "elsewhere";
