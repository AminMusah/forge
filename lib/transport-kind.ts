import { isLocalBaseURL } from "@/lib/connection";
import type { Model } from "@/lib/types";

/** Which backend answers a chat model. */
export type TransportKind = "browser" | "local" | "byo" | "hf-router";

/**
 * Marks a model id as belonging to the BYO connection rather than the catalog.
 *
 * Lives here rather than with the model store because selectTransport must read
 * it without importing the store — the point of this module is that it can be
 * exercised without standing up the store graph.
 */
export const BYO_CHAT_PREFIX = "byo-chat:";

/**
 * The transport decision, as a pure function of the two facts it turns on.
 *
 * `Model.runtime` and `Model.chatConnection` are NOT interchangeable and don't
 * collapse into one field: `runtime` says where the weights execute and is read
 * across the models catalog, HF search and playground routing, while
 * `chatConnection` marks the synthetic BYO model and is read nowhere but the
 * chat transport. This is the one place that combines them.
 *
 * The baseURL is passed in rather than read from the chat-provider store so this
 * stays free of store imports — the whole point of naming the decision is that
 * it can be exercised without standing up the store graph.
 */
export function selectTransport(
  // Absent when a chat's pinned model has been deleted from the catalog, or —
  // for a BYO chat — simply not resolved YET; see modelId below.
  model: Model | null | undefined,
  chatBaseURL: string | null,
  /**
   * The chat's pinned id. Load-bearing when the model can't be resolved: the
   * chat provider is fetched after mount (its key is httpOnly, so only the
   * server knows one is set), so on a fresh load a BYO chat has no model to
   * resolve against — but its ID still says it is one. Without this the first
   * message goes to the router and asks for a Hugging Face token the user never
   * chose. /api/chat-byo reads the connection from the cookie server-side, so it
   * can answer even while the client is still ignorant of it.
   */
  modelId?: string
): TransportKind {
  // A browser model runs on the user's GPU whatever else is configured.
  if (model?.runtime === "browser") return "browser";
  if (model?.chatConnection || modelId?.startsWith(BYO_CHAT_PREFIX)) {
    // A localhost provider must be called from the browser — a hosted server
    // can't reach the user's machine — so it needs its own transport rather
    // than the /api/chat-byo round trip.
    return isLocalBaseURL(chatBaseURL ?? "") ? "local" : "byo";
  }
  return "hf-router";
}
