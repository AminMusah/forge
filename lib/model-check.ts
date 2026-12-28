import { decodeBlobToMono16k } from "@/lib/audio";
import { loadSpecFor, run, type RunInput } from "@/lib/browser-models";
import { ForgeError, type FailureCode } from "@/lib/forge-error";
import { checkContract, playgroundContract } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/** Compares what a user's own model answers with what they expect, and keeps their examples for its next files. */

export interface Example {
  /** A picture or a recording, or the text itself. */
  input: File | string;
  expected: string;
}

export type Verdict =
  | { is: "match" | "miss"; answer: string }
  /** The example is at fault, not the model. */
  | { is: "unusable"; why: string };

/** Its own bucket: listDownloads() counts everything in the models' one. */
const BUCKET = "forge-check-examples";
/** Only a key. The Cache API wants an address, and nothing asks for this one. */
const keyOf = (modelId: string) => `https://forge.invalid/${modelId}`;

export async function saveExamples(modelId: string, examples: readonly Example[]): Promise<void> {
  if (examples.length === 0) return dropExamples(modelId);
  const form = new FormData();
  for (const { input, expected } of examples) {
    form.append("input", input);
    form.append("expected", expected);
  }
  await (await caches.open(BUCKET)).put(keyOf(modelId), new Response(form));
}

export async function loadExamples(modelId: string): Promise<Example[]> {
  const stored = await (await caches.open(BUCKET)).match(keyOf(modelId));
  if (!stored) return [];
  const form = await stored.formData();
  const expected = form.getAll("expected").map(String);
  // A form writes every line break as CRLF.
  return form.getAll("input").map((input, i) => ({ input: typeof input === "string" ? input.replaceAll("\r\n", "\n") : input, expected: expected[i] ?? "" }));
}

export async function dropExamples(modelId: string): Promise<void> {
  await (await caches.open(BUCKET)).delete(keyOf(modelId));
}

const dataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const READ: Record<"image" | "audio" | "text", (input: File) => Promise<RunInput>> = {
  image: async (file) => ({ image: await dataUrl(file) }),
  audio: async (file) => ({ audioSamples: await decodeBlobToMono16k(file) }),
  text: async (file) => ({ text: await file.text() }),
};

const EXAMPLE_AT_FAULT: readonly FailureCode[] = ["unreadable-image", "no-speech"];

/** Rejects when the model can't run: every other example would fail the same way. */
export async function checkExample(model: Model, { input, expected }: Example, signal: AbortSignal, onProgress?: (text: string) => void): Promise<Verdict> {
  const contract = checkContract(model.task);
  if (!contract) throw new Error(`${model.task} has no check.`);
  let prepared: RunInput;
  try {
    prepared = typeof input === "string" ? { text: input } : await READ[playgroundContract(model.task).input](input);
  } catch (error) {
    return { is: "unusable", why: error instanceof Error ? error.message : String(error) };
  }
  try {
    const answer = contract.answerOf(await run(loadSpecFor(model), prepared, { signal, onProgress }));
    return { is: contract.matches(answer, expected) ? "match" : "miss", answer };
  } catch (error) {
    if (error instanceof ForgeError && EXAMPLE_AT_FAULT.includes(error.code)) return { is: "unusable", why: error.message };
    throw error;
  }
}
