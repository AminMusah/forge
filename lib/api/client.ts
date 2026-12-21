import { ForgeError, type FailureCode } from "@/lib/forge-error";
import { routes, type RouteContract } from "@/lib/api/routes";

/** Failures any call can meet, whatever its route declares. */
type TransportCode = "invalid-request" | "edge-rejected" | "network" | "unknown";
const TRANSPORT: readonly FailureCode[] = ["invalid-request", "edge-rejected", "network", "unknown"];

export type ApiError<Code extends FailureCode> = ForgeError & { readonly code: Code | TransportCode };
export type ApiResult<T, Code extends FailureCode> =
  | { ok: true; value: T }
  | { ok: false; error: ApiError<Code> };

/**
 * Calls a Forge route. Every failure comes back as a result: the route's own
 * (its code, from the `forge: 1` wire), an edge rejection (anything without
 * the marker, an HTML page included), or the network. Only a stop rejects,
 * so a caller can tell "stopped" from "failed" by its signal. For work that
 * must outlive the page, pass DETACHED.
 */
export async function callApi<Req, Res, Code extends FailureCode>(
  contract: RouteContract<Req, Res, Code>,
  body: Req,
  { signal }: { signal: AbortSignal }
): Promise<ApiResult<Res, Code>> {
  let res: Response;
  try {
    res = await fetch(
      contract.path,
      contract.method === "POST"
        ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }
        : { method: contract.method, signal }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, error: new ForgeError("network", String(error)) as ApiError<Code> };
  }
  const text = await res.text();
  if (!res.ok) {
    const error = readApiError(text, res.status);
    const declared = error.code in contract.errors || TRANSPORT.includes(error.code);
    return {
      ok: false,
      error: (declared ? error : new ForgeError("unknown", `${contract.path} answered ${error.code}, which its contract doesn't list`)) as ApiError<Code>,
    };
  }
  const value = contract.response.safeParse(parseJson(text));
  if (!value.success) {
    return { ok: false, error: new ForgeError("unknown", `${contract.path} answered a body its contract doesn't describe`) as ApiError<Code> };
  }
  return { ok: true, value: value.data };
}

/** Reads a failed response's body: our ForgeError when it carries the marker, else an edge rejection. */
export function readApiError(text: string, status: number): ForgeError {
  return ForgeError.fromWire(parseJson(text), status);
}

/**
 * The fetch for the AI SDK's chat transport on a serveStream() route. A failed
 * response throws the route's ForgeError, so the chat's onError can branch on
 * its code. Left alone, the SDK throws the body text and drops the status.
 */
export const streamFetch: typeof fetch = async (input, init) => {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new ForgeError("network", String(error));
  }
  if (!res.ok) throw readApiError(await res.text(), res.status);
  return res;
};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

type Signal = { signal: AbortSignal };
type Call<C> =
  C extends RouteContract<infer Req, infer Res, infer Code>
    ? undefined extends Req
      ? (o: Signal) => Promise<ApiResult<Res, Code>>
      : (body: Req, o: Signal) => Promise<ApiResult<Res, Code>>
    : never;
type Facade<T> = {
  [K in keyof T as T[K] extends { kind: "stream" } ? never : K]: T[K] extends { kind: "json" } ? Call<T[K]> : Facade<T[K]>;
};

function facade<T>(node: T): Facade<T> {
  const contract = node as RouteContract<unknown, unknown, FailureCode>;
  if (contract.kind === "json") {
    const call =
      contract.method === "POST"
        ? (body: unknown, o: Signal) => callApi(contract, body, o)
        : (o: Signal) => callApi(contract, undefined, o);
    return call as unknown as Facade<T>;
  }
  const entries = Object.entries(node as Record<string, unknown>)
    .filter(([, child]) => (child as { kind?: string }).kind !== "stream")
    .map(([key, child]) => [key, facade(child)]);
  return Object.fromEntries(entries) as Facade<T>;
}

/** callApi for every JSON route, shaped like `routes`: `api.token.save({ token }, { signal })`. */
export const api = facade(routes);
