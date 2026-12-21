import { routes } from "@/lib/api/routes";
import { CHAT_COOKIE } from "@/lib/connection";
import { providerRoute } from "@/lib/provider-route";

/**
 * The user's BYO chat connection — an OpenAI-compatible endpoint for chatting
 * against their own provider (a local Ollama, or a proprietary frontier model as
 * a baseline). Additive: the HF-token chat path (lib/hf-router) is untouched;
 * this is a peer transport.
 */
export const { GET, POST, DELETE } = providerRoute(CHAT_COOKIE, routes.chatProvider);
