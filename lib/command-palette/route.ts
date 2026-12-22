import { loadSpecFor, route } from "@/lib/browser-models";
import { COMMAND_MODEL } from "@/lib/command-palette/model";
import { toolSpecs } from "@/lib/command-palette/tool-specs";
import { parseToolCall, type ParsedCall } from "@/lib/command-palette/parse-tool-call";
import { DETACHED } from "@/lib/lifetime";

/**
 * Route a natural-language command through FunctionGemma to a structured call.
 *
 * The worker's load() downloads and compiles the model on first use, so its
 * progress ("Downloading weights… N%") flows through `onProgress` — no separate
 * preload. Returns the parsed call plus the raw model turn, so a miss (call ===
 * null) is inspectable rather than silent.
 */
export async function routeCommand(
  text: string,
  onProgress?: (status: string) => void
): Promise<{ call: ParsedCall | null; raw: string }> {
  const raw = await route(loadSpecFor(COMMAND_MODEL), [{ role: "user", content: text }], toolSpecs, {
    signal: DETACHED,
    onProgress,
  });
  return { call: parseToolCall(raw), raw };
}
