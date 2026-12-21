import { routes } from "@/lib/api/routes";
import { CODEGEN_COOKIE } from "@/lib/connection";
import { providerRoute } from "@/lib/provider-route";

/**
 * The user's BYO codegen connection — the OpenAI-compatible endpoint that writes
 * playground UIs, on their key and their quota rather than Forge's shared
 * default.
 */
export const { GET, POST, DELETE } = providerRoute(CODEGEN_COOKIE, routes.codegenProvider);
