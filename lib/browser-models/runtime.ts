/** transformers.js's Cache Storage bucket. Set explicitly so listing and removal read the bucket the library writes. */
export const CACHE_NAME = "transformers-cache";

let library: Promise<typeof import("@huggingface/transformers")> | null = null;

/** The library, configured once per thread. Imported lazily so a page pays for it only when it touches a model. */
export function transformers(): Promise<typeof import("@huggingface/transformers")> {
  library ??= import("@huggingface/transformers")
    .then((t) => {
      // Fetch weights from the Hub, never from our own origin. Left on, the
      // library probes `/models/<id>/…` first, and Forge has a /models route.
      t.env.allowLocalModels = false;
      t.env.cacheKey = CACHE_NAME;
      return t;
    })
    .catch((error: unknown) => {
      library = null;
      throw error;
    });
  return library;
}
