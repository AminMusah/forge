import type { DynamicCache, PreTrainedModel, Tensor } from "@huggingface/transformers";

import { transformers } from "./runtime";

/**
 * How many tokens of a prompt one call to the model gets. The model reads all of
 * them in one piece of GPU work, and Windows can reset a graphics driver that is
 * busy with one for over two seconds. On an integrated Intel GPU, 493 tokens of a
 * 0.5B model took 4 seconds as one piece and 1.1 seconds at this size, and reading
 * the whole prompt took as long as before. At 64 it could take far longer while the
 * screen was drawing.
 */
export const PIECE_TOKENS = 128;

type Prompt = { input_ids: Tensor };
type CausalModel = Pick<PreTrainedModel, "sessions"> & ((inputs: Record<string, unknown>) => Promise<Record<string, Tensor>>);

const PLAIN_CACHE = /^past_key_values\.\d+\.(key|value)$/;

/** Whether what the model remembers of a prompt is a key and a value per layer. Another kind may not carry over from piece to piece, so those models get their prompts whole. */
function remembersPlainly({ sessions }: CausalModel): boolean {
  const names: readonly string[] = sessions.model?.inputNames ?? [];
  const past = names.filter((name) => name.startsWith("past"));
  return past.length > 0 && past.every((name) => PLAIN_CACHE.test(name));
}

/**
 * Has the model read all of a long prompt but its last piece, and returns what it
 * remembers, for generate()'s `past_key_values`. Null when there is nothing to
 * split. The caller disposes the cache. It ends early, with a cache to dispose,
 * once `stopped()` is true.
 */
export async function readInPieces(model: CausalModel, { input_ids: ids }: Prompt, stopped: () => boolean): Promise<DynamicCache | null> {
  const length = ids.dims[1];
  if (length <= PIECE_TOKENS || !remembersPlainly(model)) return null;
  const { DynamicCache, Tensor } = await transformers();
  const cache = new DynamicCache();
  try {
    for (let end = PIECE_TOKENS; end < length && !stopped(); end += PIECE_TOKENS) {
      const answer = await model({
        input_ids: ids.slice(null, [end - PIECE_TOKENS, end]),
        attention_mask: new Tensor("int64", new BigInt64Array(end).fill(BigInt(1)), [1, end]),
        past_key_values: end === PIECE_TOKENS ? null : cache,
        // For the models that can leave out the other tokens' scores, which nobody reads.
        num_logits_to_keep: new Tensor("int64", [BigInt(1)], []),
      });
      const remembered = Object.entries(answer).filter(([name]) => name.startsWith("present"));
      cache.update(Object.fromEntries(remembered.map(([name, value]) => [name.replace("present", "past_key_values"), value])));
    }
    return cache;
  } catch (error) {
    await forget(cache);
    throw error;
  }
}

/** Frees a cache. After a lost GPU there is nothing left to free, and saying so would hide the loss. */
export async function forget(cache: DynamicCache | null): Promise<void> {
  await cache?.dispose().catch(() => {});
}
