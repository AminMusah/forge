import { useCodegenProviderStore } from "@/hooks/use-codegen-provider-store";
import { api } from "@/lib/api/client";
import type { RequestOf, routes } from "@/lib/api/routes";
import { playgroundContract } from "@/lib/tasks";
import { localFailure } from "@/lib/deployment/client";
import { ForgeError } from "@/lib/forge-error";
import {
  buildCodegenPrompt,
  extractCode,
} from "@/lib/playground/codegen-prompt";
import { isLocalBaseURL } from "@/lib/connection";

/**
 * Client-side wrapper for codegen. Thin on purpose — the orchestration
 * (compile, auto-fix, versioning) lives with the UI state that owns it.
 *
 * A cloud provider (or the shared default) runs on the server (/api/codegen),
 * keeping the key httpOnly. A LOCAL (Ollama) provider runs HERE in the browser:
 * a hosted server can't reach the user's localhost, and a keyless local endpoint
 * has nothing to protect — so the same seam decides both where the model runs
 * and where the key may live.
 *
 * Failures throw a ForgeError. `allowance-spent` is the dead end retrying can't
 * clear; anything else (a 502, a 429) is worth another try, and often works on
 * the second attempt — codegen isn't deterministic.
 */

export type CodegenBody = RequestOf<typeof routes.codegen>;

export async function requestPlayground(
  body: CodegenBody,
  signal: AbortSignal
): Promise<string> {
  const { hasProvider, baseURL, modelId } = useCodegenProviderStore.getState();
  if (hasProvider && baseURL && modelId && isLocalBaseURL(baseURL)) {
    return requestLocal(body, baseURL, modelId, signal);
  }
  const r = await api.codegen(body, { signal });
  if (!r.ok) throw r.error;
  return r.value.code;
}

/** Generate against a local endpoint directly from the browser (no server hop). */
async function requestLocal(
  body: CodegenBody,
  baseURL: string,
  modelId: string,
  signal: AbortSignal
): Promise<string> {
  const { system, prompt } = buildCodegenPrompt(
    body.task,
    playgroundContract(body.task),
    body.request ?? "",
    { previousCode: body.previousCode, instruction: body.instruction }
  );

  // Loaded here, not at module scope: this branch only runs for a LOCAL (Ollama)
  // codegen provider, and the module is reachable from the playground surface —
  // no reason to ship the provider SDK to everyone who never takes this path.
  const [{ createOpenAICompatible }, { generateText }] = await Promise.all([
    import("@ai-sdk/openai-compatible"),
    import("ai"),
  ]);

  // A local endpoint (Ollama) ignores auth; a placeholder key satisfies clients
  // that always attach a bearer.
  const model = createOpenAICompatible({
    name: "local-codegen",
    baseURL,
    apiKey: "local",
  })(modelId);

  let text: string;
  try {
    // A cap bounds a runaway — a reasoning model (e.g. gpt-oss) can otherwise
    // "think" for many thousands of tokens and never stop. 8000 still leaves
    // ample room for a single-file playground (~2-4k) plus its reasoning; raise
    // it if a large generation truncates. (The Stop button is the manual escape.)
    ({ text } = await generateText({
      model,
      system,
      prompt,
      maxOutputTokens: 8000,
      maxRetries: 1,
      abortSignal: signal,
    }));
  } catch (error) {
    // Let a stop surface as-is so the caller can tell "stopped" from "failed".
    if (signal.aborted) throw error;
    throw localFailure(error);
  }
  const code = extractCode(text);
  if (!code) throw new ForgeError("no-code");
  return code;
}
