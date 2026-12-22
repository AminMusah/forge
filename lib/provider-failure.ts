import { APICallError } from "ai";

import { ForgeError } from "@/lib/forge-error";

/**
 * A route's failed provider call, as a ForgeError. The AI SDK masks an HTTP
 * failure behind generic text ("The request was rejected as invalid"), so the
 * code comes from the status and the detail is what the provider's body said.
 * lib/hf-router.ts digs the router's real status out of the HTTP 200 it hides
 * failures in, so a 402 here is a real "no credits left".
 *
 * Apart from lib/forge-error.ts because the model worker bundles that module
 * and has no use for the AI SDK.
 */
export function providerFailure(error: unknown): ForgeError {
  if (error instanceof ForgeError) return error;
  let detail = error instanceof Error ? error.message : String(error);
  if (!APICallError.isInstance(error)) return new ForgeError("upstream-failed", detail);
  try {
    const body = JSON.parse(error.responseBody ?? "");
    const said = body?.error?.message ?? body?.error ?? body?.message;
    if (typeof said === "string" && said) detail = said;
  } catch {
    // Not JSON (an HTML error page): the SDK's own message is all there is.
  }
  if (error.statusCode === 402) return new ForgeError("allowance-spent", detail);
  if (error.statusCode === 429) return new ForgeError("rate-limited", detail);
  return new ForgeError("upstream-failed", detail);
}
