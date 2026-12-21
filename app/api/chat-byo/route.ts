import {
  streamText,
  convertToModelMessages,
  createUIMessageStreamResponse,
  toUIMessageStream,
  wrapLanguageModel,
  type UIMessage,
} from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import { routes } from "@/lib/api/routes";
import { serveStream } from "@/lib/api/server";
import { classify } from "@/lib/forge-error";
import { reasoningMiddleware, withoutReasoning } from "@/lib/reasoning";
import {
  CHAT_COOKIE,
  parseConnection,
} from "@/lib/connection";
import { fetchGuarded } from "@/lib/connection-policy";

/**
 * Chat against the user's BYO OpenAI-compatible connection (local Ollama, or a
 * proprietary baseline). A PEER to /api/chat — kept separate on purpose so the
 * HF Responses-API path (lib/hf-router, with its hard-won hidden-failure
 * recovery) stays completely untouched. The connection defines the model; the
 * client only sends the transcript.
 */
export const POST = serveStream(routes.chatByo, async ({ body, signal, cookies, fail }) => {
  const conn = parseConnection(cookies.get(CHAT_COOKIE)?.value);
  if (!conn) return fail("needs-provider");
  const { messages, reasoning } = body;

  // Some OpenAI-compatible providers stream chain-of-thought inline, closed by
  // </think> with no opening tag. (Providers that use a native reasoning_content
  // delta are surfaced by the SDK provider directly.)
  const model = wrapLanguageModel({
    model: createOpenAICompatible({
      name: "byo-chat",
      baseURL: conn.baseURL,
      apiKey: conn.apiKey,
      fetch: fetchGuarded,
    })(conn.modelId),
    middleware: reasoningMiddleware(reasoning === true),
  });

  const result = streamText({
    model,
    messages: await convertToModelMessages(
      withoutReasoning(messages as UIMessage[])
    ),
    maxRetries: 2,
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
