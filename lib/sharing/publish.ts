import { savedFiles } from "@/lib/browser-models";
import { DETACHED } from "@/lib/lifetime";
import type { Model } from "@/lib/types";

import { forgetHubSession, type HubSession } from "./hugging-face";
import { forgeFiles, type Licence } from "./repo";

const HUB = "https://huggingface.co";

export interface Publication {
  model: Model & { filesId: string };
  /** The repo's name in the user's account. */
  name: string;
  licence: Licence;
  /** The code of the test page. A chat model has none. */
  page?: string;
}

/** A model as it is on Hugging Face. `revision` is the commit that holds these files. */
export interface Published {
  repo: string;
  revision: string;
}

export type PublishProblem =
  | { is: "name-taken" }
  | { is: "signed-out" }
  | { is: "failed"; says: string };

/** Says what went wrong. `leftover` is a private repo that couldn't be deleted again. */
export class PublishError extends Error {
  constructor(
    readonly problem: PublishProblem,
    readonly leftover?: string
  ) {
    super(problem.is);
  }
}

function problemOf(error: unknown): PublishProblem {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  if (status === 409) return { is: "name-taken" };
  if (status === 401) return { is: "signed-out" };
  if (typeof status === "number") return { is: "failed", says: `Hugging Face refused it (error ${status}). Nothing was made public. Try again in a while.` };
  return { is: "failed", says: "The upload didn't finish. Nothing was made public. Check your connection and try again." };
}

/**
 * Puts a model from this device in the user's Hugging Face account. The repo is
 * private until every file is there, and is deleted again if the upload stops, so
 * nobody finds half a model.
 */
export async function publish(
  { model, name, licence, page }: Publication,
  { username, accessToken }: HubSession,
  { signal, onProgress }: { signal: AbortSignal; onProgress(share: number): void }
): Promise<Published> {
  const { createRepo, deleteRepo, uploadFilesWithProgress } = await import("@huggingface/hub");
  signal.throwIfAborted();
  const repo = `${username}/${name}`;
  const target = { repo: { type: "model" as const, name: repo }, accessToken };
  let created = false;
  try {
    const files = new Map([...(await savedFiles(model.filesId)), ...forgeFiles({ repo, model, licence, page })]);
    // Not stopped half way: the answer says whether there is a repo to delete.
    await createRepo({ ...target, visibility: "private" });
    created = true;
    signal.throwIfAborted();

    const total = [...files.values()].reduce((sum, { size }) => sum + size, 0);
    const sent = new Map<string, number>();
    const upload = uploadFilesWithProgress({
      ...target,
      commitTitle: "Publish from Forge",
      files: [...files].map(([path, content]) => ({ path, content })),
      abortSignal: signal,
    });
    let step = await upload.next();
    while (!step.done) {
      const event = step.value;
      if (event.event === "fileProgress" && event.state === "uploading") {
        sent.set(event.path, event.progress * (files.get(event.path)?.size ?? 0));
        onProgress([...sent.values()].reduce((sum, bytes) => sum + bytes, 0) / total);
      }
      step = await upload.next();
    }
    signal.throwIfAborted();
    const revision = step.value?.commit.oid;
    if (!revision) throw new Error("Hugging Face named no commit");

    // The last step, and it can't be stopped: from here on the model is public.
    const opened = await fetch(`${HUB}/api/models/${repo}/settings`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ visibility: "public" }),
      signal: DETACHED,
    });
    if (!opened.ok) throw Object.assign(new Error("settings"), { statusCode: opened.status });
    return { repo, revision };
  } catch (error) {
    const deleted = !created || (await deleteRepo(target).then(() => true, () => false));
    const problem = problemOf(error);
    if (problem.is === "signed-out") forgetHubSession();
    if (deleted) signal.throwIfAborted();
    throw new PublishError(problem, deleted ? undefined : repo);
  }
}
