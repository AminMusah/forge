import { z } from "zod";

import { runRecordSchema } from "@/lib/browser-models/run-record";
import type { FailureCode } from "@/lib/forge-error";
import { hfTasks, type HfTask } from "@/lib/tasks";

/**
 * Every Forge route, as data both ends read. The server builds its handler
 * from a contract with serve()/serveStream() (lib/api/server.ts), and the
 * browser calls it with callApi()/api.* (lib/api/client.ts), so the request
 * type, the success body and the failure codes can't drift apart.
 */

type Path = `/api/${string}`;

/** Codes a route may answer, each with its HTTP status. "invalid-request" (400) is implied for every route. */
type Errors<Code extends FailureCode> = Readonly<Record<Code, number>>;

export interface RouteContract<Req, Res, Code extends FailureCode> {
  kind: "json";
  method: "GET" | "POST" | "DELETE";
  path: Path;
  request: z.ZodType<Req>;
  /** A larger body is refused before it is parsed. Absent, the host's own limit applies. */
  maxBytes?: number;
  response: z.ZodType<Res>;
  errors: Errors<Code>;
}

/** A route that answers a UI message stream (the AI SDK's chat transport reads it). */
export interface StreamContract<Req, Code extends FailureCode> {
  kind: "stream";
  method: "POST";
  path: Path;
  request: z.ZodType<Req>;
  errors: Errors<Code>;
}

const json = <Req, Res, Code extends FailureCode = never>(
  c: Omit<RouteContract<Req, Res, Code>, "kind">
): RouteContract<Req, Res, Code> => ({ kind: "json", ...c });

const stream = <Req, Code extends FailureCode = never>(
  c: Omit<StreamContract<Req, Code>, "kind" | "method">
): StreamContract<Req, Code> => ({ kind: "stream", method: "POST", ...c });

const none = z.undefined();

// The AI SDK owns a message's shape: check it's a non-empty array and let
// convertToModelMessages reject anything malformed inside it.
const messages = z.array(z.unknown()).min(1);

/** The BYO-connection endpoints. Chat and codegen differ only in which cookie they own. */
function provider(path: Path) {
  return {
    status: json({
      method: "GET",
      path,
      request: none,
      // The baseURL and modelId, never the key.
      response: z.discriminatedUnion("hasProvider", [
        z.object({ hasProvider: z.literal(true), baseURL: z.string(), modelId: z.string() }),
        z.object({ hasProvider: z.literal(false) }),
      ]),
      errors: {},
    }),
    save: json({
      method: "POST",
      path,
      request: z.object({
        baseURL: z.string().url().max(500),
        // A localhost endpoint (Ollama) needs no key. A cloud endpoint with an
        // empty key fails the server's /models check.
        apiKey: z.string().max(400).optional(),
        modelId: z.string().min(1).max(200),
      }),
      // `models`: the provider's /models catalog, from the verify fetch, for the model-id field.
      response: z.object({
        hasProvider: z.literal(true),
        baseURL: z.string(),
        modelId: z.string(),
        models: z.array(z.string()),
      }),
      errors: { "local-when-hosted": 400, "endpoint-refused": 400, "endpoint-unverified": 502 },
    }),
    clear: json({
      method: "DELETE",
      path,
      request: none,
      response: z.object({ hasProvider: z.literal(false) }),
      errors: {},
    }),
  };
}

export const routes = {
  codegen: json({
    method: "POST",
    path: "/api/codegen",
    request: z.object({
      task: z.enum(hfTasks as [HfTask, ...HfTask[]]),
      // The caps are generous: a detailed brief is a legitimate request, not abuse.
      /** Fresh generation: what to build. */
      request: z.string().max(16000).optional(),
      /** Modify or fix: the current file to edit. */
      previousCode: z.string().max(50000).optional(),
      /** The change to apply (a user modification, or a compile-error fix). */
      instruction: z.string().max(16000).optional(),
    }),
    response: z.object({ code: z.string().min(1) }),
    errors: { "allowance-spent": 402, "rate-limited": 429, "no-code": 502, "upstream-failed": 502 },
  }),
  chat: stream({
    path: "/api/chat",
    request: z.object({
      messages,
      modelId: z.string().min(1).max(200),
      // Interpolated into `${modelId}:${provider}`: never pass through unchecked.
      provider: z.string().regex(/^[a-z0-9-]+$/).optional(),
      reasoning: z.boolean().optional(),
    }),
    errors: { "needs-token": 401 },
  }),
  chatByo: stream({
    path: "/api/chat-byo",
    request: z.object({
      messages,
      /** The model is known to emit chain-of-thought before its answer. */
      reasoning: z.boolean().optional(),
    }),
    errors: { "needs-provider": 401 },
  }),
  token: {
    status: json({
      method: "GET",
      path: "/api/token",
      request: none,
      // Whether a token is stored, never the token itself.
      response: z.object({ hasToken: z.boolean() }),
      errors: {},
    }),
    save: json({
      method: "POST",
      path: "/api/token",
      request: z.object({ token: z.string().min(1).max(200) }),
      response: z.object({ hasToken: z.literal(true), name: z.string().nullable() }),
      errors: { "token-rejected": 401, "hf-unreachable": 502 },
    }),
    clear: json({
      method: "DELETE",
      path: "/api/token",
      request: none,
      response: z.object({ hasToken: z.literal(false) }),
      errors: {},
    }),
  },
  /** One run record for the community benchmark. */
  runs: json({
    method: "POST",
    path: "/api/runs",
    request: runRecordSchema,
    // The longest record is under 1 KB.
    maxBytes: 4096,
    // "not-configured" is an answer, not a failure: a Forge without a benchmark store works as intended.
    response: z.object({ result: z.enum(["stored", "not-configured"]) }),
    errors: { "run-refused": 422, "hf-unreachable": 502, "upstream-failed": 502 },
  }),
  chatProvider: provider("/api/chat-provider"),
  codegenProvider: provider("/api/codegen-provider"),
};

export type ProviderRoutes = ReturnType<typeof provider>;

/** What a caller sends to a route. */
export type RequestOf<C> = C extends { request: z.ZodType<infer Req> } ? Req : never;
