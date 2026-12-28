import { z } from "zod";

import { savedFiles } from "@/lib/browser-models";
import { DETACHED } from "@/lib/lifetime";
import type { Model } from "@/lib/types";

import { forgetHubSession, type HubSession } from "./hugging-face";
import { forgeFiles, PAGE, type Licence } from "./repo";

const HUB = "https://huggingface.co";

/** A model with files saved on this device. */
export type SavedModel = Model & { filesId: string };

export interface Publication {
  model: SavedModel;
  /** The repo's name in the user's account. */
  name: string;
  licence: Licence;
  /** The code of the test page. A chat model has none. */
  page?: string;
}

/** A model as it is on Hugging Face. */
export interface Published {
  repo: string;
  /** The commit that holds these files. */
  revision: string;
  /** What Forge put there. Anything else in the repo is the owner's own, and stays. */
  paths: string[];
}

export type PublishProblem =
  | { is: "name-taken" }
  | { is: "signed-out" }
  /** The shared copy was deleted on Hugging Face. */
  | { is: "gone" }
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

/** A failure as the user hears it. `outcome` says what it means for what is public. */
function problemOf(error: unknown, outcome: string): PublishProblem {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  if (status === 409) return { is: "name-taken" };
  if (status === 401) {
    forgetHubSession();
    return { is: "signed-out" };
  }
  if (typeof status === "number") return { is: "failed", says: `Hugging Face refused it (error ${status}). ${outcome} Try again in a while.` };
  return { is: "failed", says: `That didn't finish. ${outcome} Check your connection and try again.` };
}

const refusal = (statusCode: number) => Object.assign(new Error(`Hugging Face answered ${statusCode}`), { statusCode });

interface Upload {
  signal: AbortSignal;
  onProgress(share: number): void;
}

const targetOf = (repo: string, { accessToken }: HubSession) => ({ repo: { type: "model" as const, name: repo }, accessToken });

/** Puts all of `files` in the repo and takes `stale` out, as one commit, so nobody can get half of it. Returns the commit. */
async function commitFiles(target: ReturnType<typeof targetOf>, title: string, files: Map<string, Blob>, stale: string[], { signal, onProgress }: Upload): Promise<string> {
  const { commitIter } = await import("@huggingface/hub");
  const total = [...files.values()].reduce((sum, { size }) => sum + size, 0);
  const sent = new Map<string, number>();
  const upload = commitIter({
    ...target,
    title,
    operations: [
      ...[...files].map(([path, content]) => ({ operation: "addOrUpdate" as const, path, content })),
      ...stale.map((path) => ({ operation: "delete" as const, path })),
    ],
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
  const revision = step.value?.commit.oid;
  if (!revision) throw new Error("Hugging Face named no commit");
  return revision;
}

/**
 * Puts a model from this device in the user's Hugging Face account. The repo is
 * private until every file is there, and is deleted again if the upload stops, so
 * nobody finds half a model.
 */
export async function publish({ model, name, licence, page }: Publication, session: HubSession, upload: Upload): Promise<Published> {
  const { signal } = upload;
  const { createRepo, deleteRepo } = await import("@huggingface/hub");
  signal.throwIfAborted();
  const repo = `${session.username}/${name}`;
  const target = targetOf(repo, session);
  let created = false;
  try {
    const files = new Map([...(await savedFiles(model.filesId)), ...forgeFiles({ repo, model, licence, page })]);
    // Not stopped half way: the answer says whether there is a repo to delete.
    await createRepo({ ...target, visibility: "private" });
    created = true;
    signal.throwIfAborted();
    const revision = await commitFiles(target, "Publish from Forge", files, [], upload);
    signal.throwIfAborted();

    // The last step, and it can't be stopped: from here on the model is public.
    const opened = await fetch(`${HUB}/api/models/${repo}/settings`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${session.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ visibility: "public" }),
      signal: DETACHED,
    });
    if (!opened.ok) throw refusal(opened.status);
    return { repo, revision, paths: [...files.keys()] };
  } catch (error) {
    const deleted = !created || (await deleteRepo(target).then(() => true, () => false));
    const problem = problemOf(error, "Nothing was made public.");
    if (deleted) signal.throwIfAborted();
    throw new PublishError(problem, deleted ? undefined : repo);
  }
}

const headSchema = z.object({ sha: z.string() });

/** The repo's newest commit, or null when the repo is gone. */
async function headOf(repo: string, { accessToken }: HubSession, signal: AbortSignal): Promise<string | null> {
  const answer = await fetch(`${HUB}/api/models/${repo}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store", signal });
  if (answer.status === 404) return null;
  if (!answer.ok) throw refusal(answer.status);
  return headSchema.parse(await answer.json()).sha;
}

/**
 * Replaces the shared copy with the one on this device. Visitors get the old one
 * until all of the new one is there. The owner's README, and with it the licence,
 * is left alone: they may have changed it on Hugging Face. So is the test page
 * when this device no longer has it.
 */
export async function updateShared(shared: Published, { model, page }: Pick<Publication, "model" | "page">, session: HubSession, upload: Upload): Promise<Published> {
  const { repo } = shared;
  let before: string | null = null;
  let paths: string[] = [];
  try {
    const files = new Map([...(await savedFiles(model.filesId)), ...forgeFiles({ repo, model, licence: "none", page })]);
    files.delete("README.md");
    const kept = shared.paths.filter((path) => path === "README.md" || (path === PAGE && !page));
    paths = [...files.keys(), ...kept];
    before = await headOf(repo, session, upload.signal);
    if (!before) throw new PublishError({ is: "gone" });
    const stale = shared.paths.filter((path) => !paths.includes(path));
    return { repo, revision: await commitFiles(targetOf(repo, session), "Update from Forge", files, stale, upload), paths };
  } catch (error) {
    if (error instanceof PublishError) throw error;
    // Stopped or cut off in its last step, it may have arrived all the same.
    const now = before && (await headOf(repo, session, DETACHED).catch(() => null));
    if (now && now !== before) return { repo, revision: now, paths };
    upload.signal.throwIfAborted();
    throw new PublishError(problemOf(error, "The shared copy hasn't changed."));
  }
}

/** Deletes the shared copy from Hugging Face. One that is gone already counts as deleted. */
export async function stopSharing(repo: string, session: HubSession): Promise<void> {
  try {
    if ((await headOf(repo, session, DETACHED)) === null) return;
    const { deleteRepo } = await import("@huggingface/hub");
    await deleteRepo(targetOf(repo, session));
  } catch (error) {
    throw new PublishError(problemOf(error, "The model is still shared."));
  }
}
