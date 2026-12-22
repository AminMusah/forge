import { generateText, type LanguageModel } from "ai";

import { routes } from "@/lib/api/routes";
import { serve } from "@/lib/api/server";
import { ForgeError, classify } from "@/lib/forge-error";
import {
  buildCodegenPrompt,
  extractCode,
} from "@/lib/playground/codegen-prompt";
import {
  FREE_CODEGEN_LIMIT,
  codegenModel,
  freeCodegenModel,
  hfCodegenModel,
} from "@/lib/playground/codegen-provider";
import {
  CODEGEN_COOKIE,
  parseConnection,
} from "@/lib/connection";
import { isHostedDeploy } from "@/lib/connection-policy";
import { taskSpec } from "@/lib/tasks";
import { TOKEN_COOKIE } from "@/app/api/token/route";

/**
 * Generates a playground UI for a task, from its contract in lib/tasks.ts.
 *
 * Resolution: the user's BYO connection wins (their key, unlimited); with none,
 * the free shared key writes the browser's first FREE_CODEGEN_LIMIT playgrounds
 * as a first-run taste (when the operator opted in), then it's BYO. That cap
 * applies on a hosted deploy only — see the `metered` comment below. See
 * codegen-provider.ts.
 */

/**
 * How many free generations this browser has spent. httpOnly so page JS can't
 * clear it. It reads as a count, which is also why the old boolean "1" written
 * by the one-shot version still means exactly "one spent" — no migration needed.
 */
const FREE_USED_COOKIE = "codegen_free_used";

/** Spent count from the cookie; anything malformed counts as none spent. */
function freeUsed(value: string | undefined): number {
  const used = Number(value);
  return Number.isInteger(used) && used > 0 ? used : 0;
}

export const POST = serve(routes.codegen, async ({ body, signal, cookies, fail }) => {
  const connection = parseConnection(cookies.get(CODEGEN_COOKIE)?.value);
  const hfToken = cookies.get(TOKEN_COOKIE)?.value;

  // Metering exists to bound the OPERATOR's bill against anonymous visitors on a
  // public deploy. Running the repo locally there are none — it's the
  // developer's own key, on their own machine, billed to them — so a cap there
  // is friction that protects nobody. Unmetered locally, capped on a deploy.
  const metered = isHostedDeploy();
  const used = freeUsed(cookies.get(FREE_USED_COOKIE)?.value);

  // 1. the user's explicit codegen key wins outright.
  let codegen = codegenModel({ connection });
  // Which rung is generating. `usingFree` already gates what a failure may say
  // and whether a generation is spent; `usingHfToken` additionally decides
  // whether a failure is allowed to fall through (see the catch below).
  let usingFree = false;
  let usingHfToken = false;
  // 2. else their HF token runs codegen on the router's coder — their own quota,
  //    unlimited, and NOT metered (usingFree stays false): it isn't the shared key.
  if (!codegen && hfToken) {
    codegen = hfCodegenModel(hfToken);
    usingHfToken = true;
  }
  // 3. else the operator's free doormat, capped, on a hosted deploy.
  if (!codegen && (!metered || used < FREE_CODEGEN_LIMIT)) {
    codegen = freeCodegenModel();
    usingFree = codegen !== null;
  }
  if (!codegen) {
    // No key, no HF token, and the free taste is spent — convert the wall.
    return fail(
      "allowance-spent",
      "You've used your free playgrounds. Add your Hugging Face token — it powers cloud chat and unlimited codegen, on your own account."
    );
  }

  const { task, request, previousCode, instruction } = body;
  const spec = taskSpec(task);
  if (spec.surface !== "playground") return fail("invalid-request", `${task} has no playground.`);

  const { system, prompt } = buildCodegenPrompt(
    task,
    spec.playground,
    request ?? "",
    { previousCode, instruction }
  );

  const generate = (model: LanguageModel) =>
    generateText({
      model,
      system,
      prompt,
      // A full single-file playground is a few hundred lines; give it room.
      maxOutputTokens: 4000,
      maxRetries: 2,
      abortSignal: signal,
    });

  let text: string;
  try {
    try {
      ({ text } = await generate(codegen.model));
    } catch (error) {
      // An HF token with nothing left in it must not leave the visitor WORSE OFF
      // than one who never added a token: rung 2 sits above the doormat, so a
      // dead rung 2 falls through to rung 3 rather than dead-ending. Depleted
      // credits arrive as a 402 — lib/hf-router.ts digs that status out of the
      // HTTP 200 the router hides it in — which is exactly the permanent-failure
      // signal to switch on. Anything else (a cold start, a 5xx) is transient and
      // must NOT burn the doormat.
      const outOfCredits = usingHfToken && classify(error, "ai-sdk").code === "allowance-spent";
      const fallback =
        outOfCredits && (!metered || used < FREE_CODEGEN_LIMIT)
          ? freeCodegenModel()
          : null;
      if (!fallback) {
        // No doormat to fall to (not opted in, or the taste is spent). Retrying
        // cannot clear this, and the client keys the dead-end wall off the code.
        if (outOfCredits) {
          return fail(
            "allowance-spent",
            "Your Hugging Face credits are used up — they reset monthly. Add a codegen provider with your own key to keep generating now."
          );
        }
        throw error;
      }
      // The doormat is generating now, so it owns both the failure vocabulary
      // and the spend — a fallback generation costs the visitor one of its free
      // playgrounds, same as if they'd never had a token.
      usingHfToken = false;
      usingFree = true;
      ({ text } = await generate(fallback.model));
    }
  } catch (error) {
    // The credits wall above is already this route's answer.
    if (error instanceof ForgeError) throw error;
    // Visitors get a generic message for a shared-key failure (below), so the
    // operator's only way to learn the key expired or was revoked is this log.
    console.error("[codegen]", usingFree ? "free key:" : "provider:", error);
    const failure = classify(error, "ai-sdk");
    // The shared free key runs on Groq's free tier, whose token-per-minute
    // budget is ORG-WIDE — so a second visitor generating in the same minute is
    // enough to trip this. It's a busy signal, not a failure, and it deserves
    // 429 plus a next step rather than a generic 502.
    if (failure.code === "rate-limited") {
      return fail(
        "rate-limited",
        usingFree
          ? "Free playgrounds are busy right now — add your Hugging Face token to skip the shared queue with your own quota, or wait a moment and try again."
          : "Your codegen provider is rate-limiting this request. Wait a moment and try again."
      );
    }
    // A BYO failure repeats what the provider said, because that's how the user
    // fixes a bad key or model id. A failure on the SHARED key must not: those
    // messages name the operator's organization and quota, which tells the
    // visitor nothing actionable and us rather more than it should.
    return fail(
      "upstream-failed",
      usingFree
        ? "The free playground service failed. Try again, or add your own codegen provider."
        : failure.detail
    );
  }

  const code = extractCode(text);
  if (!code) return fail("no-code");

  // Spend a free generation only on success — a failed or aborted attempt
  // shouldn't burn one of the visitor's few. Nothing to spend when unmetered:
  // writing a counter nobody reads would only confuse the next reader.
  if (usingFree && metered) {
    cookies.set(FREE_USED_COOKIE, String(used + 1), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
  }

  return { code };
});
