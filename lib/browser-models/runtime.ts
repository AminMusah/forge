import { isLocalModel } from "./local-id";

/** transformers.js's Cache Storage bucket. Set explicitly so listing and removal read the bucket the library writes. */
export const CACHE_NAME = "transformers-cache";

const HUB = "https://huggingface.co/";
const HUB_FILE = /^https:\/\/huggingface\.co\/(.+?)\/resolve\//;

/** The address transformers.js asks for a file at, which is also its key in the bucket. */
export const cachedFile = (filesId: string, path: string): string => `${HUB}${filesId}/resolve/main/${path}`;

/** Whose file an address is: the name the library was asked to load. Null for anything else. */
export const cachedName = (url: string): string | null => HUB_FILE.exec(url)?.[1] ?? null;

let library: Promise<typeof import("@huggingface/transformers")> | null = null;

/** The library, configured once per thread. Imported lazily so a page pays for it only when it touches a model. */
export function transformers(): Promise<typeof import("@huggingface/transformers")> {
  library ??= import("@huggingface/transformers")
    .then((t) => {
      // Fetch weights from the Hub, never from our own origin. Left on, the
      // library probes `/models/<id>/…` first, and Forge has a /models route.
      t.env.allowLocalModels = false;
      t.env.cacheKey = CACHE_NAME;
      // A local model has only the files the user picked. The library looks for
      // optional ones too, and asking the Hub for those would tell it about the model.
      const hubFetch = t.env.fetch;
      t.env.fetch = async (input, init) => {
        const name = cachedName(input instanceof Request ? input.url : String(input));
        return name && isLocalModel(name) ? new Response(null, { status: 404 }) : hubFetch(input, init);
      };
      return t;
    })
    .catch((error: unknown) => {
      library = null;
      throw error;
    });
  return library;
}
