import {
  streamText,
  convertToModelMessages,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type UIMessage,
} from "ai";

import { TOKEN_COOKIE } from "@/app/api/token/route";
import { routes } from "@/lib/api/routes";
import { serveStream } from "@/lib/api/server";
import { classify } from "@/lib/forge-error";
import { hfModel } from "@/lib/hf-router";

export const POST = serveStream(routes.chat, async ({ body, signal, cookies, fail }) => {
  // Forge holds no provider key: the caller brings their own, so a public
  // deploy can't be used as a proxy to someone else's credits.
  const apiKey = cookies.get(TOKEN_COOKIE)?.value;
  if (!apiKey) return fail("needs-token");
  const { messages, modelId, provider, reasoning } = body;

  // Any HF hub id may arrive (users add models via search); the router is the
  // source of truth and rejects unknown or non-chat models.
  const result = streamText({
    model: hfModel({ apiKey, modelId, provider, reasoning }),
    messages: await convertToModelMessages(messages as UIMessage[]),
    // Providers cold-start long-tail models; brief failures should self-heal.
    maxRetries: 3,
    // Stop means stop: without the signal the upstream generation runs to
    // completion on the caller's own token, billed for a reply nobody sees.
    abortSignal: signal,
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      sendReasoning: true,
      onError: (error) => classify(error, "ai-sdk").message,
    }),
  });
});
