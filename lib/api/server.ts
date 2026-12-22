import { cookies } from "next/headers";
import { z } from "zod";

import { ForgeError, type FailureCode } from "@/lib/forge-error";
import type { RouteContract, StreamContract } from "@/lib/api/routes";

type Cookies = Awaited<ReturnType<typeof cookies>>;

/** What every handler gets. None of it says who is asking. */
export interface AnonymousContext<Req, Code extends FailureCode> {
  body: Req;
  /** The request's own signal: the client stopped or left. Forward it to every model call (ccf27ea). */
  signal: AbortSignal;
  /** Answers with one of this route's codes. Throws, so it ends the handler. */
  fail(code: Code | "invalid-request", detail?: string): never;
}

export interface RouteContext<Req, Code extends FailureCode> extends AnonymousContext<Req, Code> {
  cookies: Cookies;
}

/** A JSON route. The handler returns the contract's success body or calls fail(). */
export function serve<Req, Res, Code extends FailureCode>(
  contract: RouteContract<Req, Res, Code>,
  impl: (ctx: RouteContext<Req, Code>) => Promise<Res>
): (req: Request) => Promise<Response> {
  return (req) => answer(contract, req, async (ctx) => Response.json(await impl({ ...ctx, cookies: await cookies() })));
}

/** A JSON route that must not know who is asking. Its handler can't reach the request, its headers or its cookies. */
export function serveAnonymous<Req, Res, Code extends FailureCode>(
  contract: RouteContract<Req, Res, Code>,
  impl: (ctx: AnonymousContext<Req, Code>) => Promise<Res>
): (req: Request) => Promise<Response> {
  return (req) => answer(contract, req, async (ctx) => Response.json(await impl(ctx)));
}

/** A streaming route. The handler returns the stream's Response or calls fail(). */
export function serveStream<Req, Code extends FailureCode>(
  contract: StreamContract<Req, Code>,
  impl: (ctx: RouteContext<Req, Code>) => Promise<Response>
): (req: Request) => Promise<Response> {
  return (req) => answer(contract, req, async (ctx) => impl({ ...ctx, cookies: await cookies() }));
}

async function answer<Req, Code extends FailureCode>(
  contract: RouteContract<Req, unknown, Code> | StreamContract<Req, Code>,
  req: Request,
  impl: (ctx: AnonymousContext<Req, Code>) => Promise<Response>
): Promise<Response> {
  const raw = contract.method === "POST" ? await jsonBody(req, "maxBytes" in contract ? contract.maxBytes : undefined) : undefined;
  const parsed = contract.request.safeParse(raw);
  if (!parsed.success) return failure(new ForgeError("invalid-request", z.prettifyError(parsed.error)), 400);

  const statusOf = (code: FailureCode): number | undefined =>
    code === "invalid-request" ? 400 : (contract.errors as Record<string, number>)[code];
  try {
    return await impl({
      body: parsed.data,
      signal: req.signal,
      fail: (code, detail) => {
        throw new ForgeError(code, detail);
      },
    });
  } catch (error) {
    const status = error instanceof ForgeError ? statusOf(error.code) : undefined;
    if (error instanceof ForgeError && status) return failure(error, status);
    // Not one of this route's answers: a bug, so keep it out of the response.
    console.error(`[${contract.path}]`, error);
    return failure(new ForgeError("unknown", "Something went wrong on Forge's side. Try again."), 500);
  }
}

/** The parsed body, or undefined when it isn't JSON or is over `maxBytes`. A stated length can lie, so it counts what arrives. */
async function jsonBody(req: Request, maxBytes = Infinity): Promise<unknown> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (const reader = req.body!.getReader(); ; ) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(await new Blob(chunks).text());
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
}

function failure(error: ForgeError, status: number): Response {
  return Response.json(error.toWire(), { status });
}
