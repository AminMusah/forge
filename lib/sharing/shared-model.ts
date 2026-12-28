import { z } from "zod";

import { DTYPES } from "@/lib/browser-models";
import { TASKS, type HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

import { licences, MANIFEST, PAGE } from "./repo";

const HUB = "https://huggingface.co";
/** Far more than a page needs, and little enough to keep in the browser's storage. */
const LONGEST_PAGE = 200_000;

const about = z.object({
  id: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  cardData: z.object({ license: z.string().optional().catch(undefined) }).optional().catch(undefined),
  siblings: z.array(z.object({ rfilename: z.string(), size: z.number().catch(0) })),
});

const manifest = z.object({
  v: z.literal(1),
  task: z.custom<HfTask>((task) => typeof task === "string" && Object.hasOwn(TASKS, task)),
  dtype: z.enum(DTYPES).optional(),
});

/** A model someone published from Forge, at the version they published last. */
export interface SharedModel {
  model: Model & { revision: string };
  owner: string;
  /** What the visitor will download. */
  bytes: number;
  licence: string;
  /** The code of its test page. A chat model has none. */
  page?: string;
}

export type Lookup = { found: "shared"; shared: SharedModel } | { found: "nothing" } | { found: "not-from-forge" };

/** Looks a shared model up on Hugging Face, as nobody in particular. Reads its description only, never the model. Rejects when Hugging Face can't be reached. */
export async function findShared(repo: string, signal: AbortSignal): Promise<Lookup> {
  // Asked anew each time: the owner may have updated it, or stopped sharing it.
  const answer = await fetch(`${HUB}/api/models/${repo}?blobs=true`, { signal, cache: "no-store" });
  // The Hub answers a stranger alike for a private repo, a deleted one and one that never was.
  if ([401, 403, 404].includes(answer.status)) return { found: "nothing" };
  if (!answer.ok) throw new Error(`Hugging Face answered ${answer.status}`);
  const { id, sha, cardData, siblings } = about.parse(await answer.json());
  if (!siblings.some(({ rfilename }) => rfilename === MANIFEST)) return { found: "not-from-forge" };

  const read = async (path: string) => {
    const file = await fetch(`${HUB}/${id}/resolve/${sha}/${path}`, { signal });
    if (!file.ok) throw new Error(`Hugging Face answered ${file.status}`);
    return file.text();
  };
  const hasPage = siblings.some(({ rfilename, size }) => rfilename === PAGE && size <= LONGEST_PAGE);
  const [settings, page] = await Promise.all([read(MANIFEST), hasPage ? read(PAGE) : undefined]);
  const told = manifest.safeParse(jsonOf(settings));
  if (!told.success) return { found: "not-from-forge" };
  const { task, dtype } = told.data;
  if (TASKS[task].surface === "playground" && !page) return { found: "not-from-forge" };

  const [owner, name] = id.split("/");
  const license = cardData?.license;
  return {
    found: "shared",
    shared: {
      model: { id, name, description: `Shared by ${owner}`, task, runtime: "browser", dtype, revision: sha },
      owner,
      bytes: siblings.filter(({ rfilename }) => ![MANIFEST, PAGE, "README.md", ".gitattributes"].includes(rfilename)).reduce((sum, { size }) => sum + size, 0),
      licence: licences.find(({ id }) => id === license)?.name ?? license ?? "None given",
      page,
    },
  };
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
