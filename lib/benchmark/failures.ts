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
 * "elsewhere": a failure of Forge's routes or of a model provider, which no job
 * in the browser meets.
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
  "files-gone": "circumstances",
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
  // Saving a local model, which happens before any job.
  "no-space": "elsewhere",
  "unreadable-file": "elsewhere",
};

export const countsAgainstModel = (code: FailureCode) => VERDICTS[code] === "model";

/** Whether a job in the browser can fail with `code` at all. */
export const isJobFailure = (code: FailureCode) => VERDICTS[code] !== "elsewhere";
