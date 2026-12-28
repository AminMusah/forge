"use client";

import * as React from "react";
import { ArrowUpRight2 } from "reicon-react";
import { toast } from "sonner";

import { Stack } from "@/components/layout";
import { findPage, Point, Problem, SignIn, Uploading, wholePercents, type Page } from "@/components/sharing/share-steps";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { forgetShare, rememberShare, type Share } from "@/hooks/use-share-store";
import { useLatestRun } from "@/lib/lifetime";
import { forgetHubSession, hubSession, type HubSession, type PageRef } from "@/lib/sharing/hugging-face";
import { PublishError, stopSharing, updateShared, type SavedModel } from "@/lib/sharing/publish";
import { sharedLink } from "@/lib/sharing/repo";

type View = { at: "overview" | "sign-in" | "confirm-stop" | "stopping"; problem?: string } | { at: "updating"; share: number };

/** The Share window of a model that is shared already: its link, updating the shared copy, and taking it down. */
export function ManageShared({ model, share, wanted, problem, onClose }: { model: SavedModel; share: Share; wanted?: PageRef; problem?: string; onClose: () => void }) {
  const { repo } = share;
  const owner = repo.split("/")[0];
  const [page] = React.useState(() => findPage(model.id, wanted, share.chatId));
  const [view, setView] = React.useState<View>({ at: "overview", problem });
  const link = sharedLink(repo);
  const changed = share.filesId !== model.filesId || (page !== null && page.versionId !== share.versionId);

  const failed = (error: unknown) => {
    const problem = error instanceof PublishError ? error.problem : null;
    if (problem?.is === "signed-out") setView({ at: "sign-in", problem: "Your sign-in has ended. Sign in again to go on." });
    else if (problem?.is === "gone") {
      forgetShare(model.id);
      toast.error("It was no longer on Hugging Face", { description: "You can share it again as a new model." });
    } else setView({ at: "overview", problem: problem?.is === "failed" ? problem.says : error instanceof Error ? error.message : String(error) });
  };
  const { start: update, stop } = useLatestRun(
    async (signal, page: Page | null, session: HubSession) => {
      const published = await updateShared(share, { model, page: page?.code }, session, {
        signal,
        onProgress: wholePercents((share) => setView({ at: "updating", share })),
      });
      // Here, not in onResult: visitors get it even if the dialog has closed meanwhile.
      rememberShare(model.id, { ...published, filesId: model.filesId, chatId: page?.chatId ?? share.chatId, versionId: page?.versionId ?? share.versionId });
    },
    {
      onResult: () => {
        setView({ at: "overview" });
        toast.success("The shared copy is up to date");
      },
      onStopped: () => setView({ at: "overview" }),
      onError: failed,
    }
  );
  const { start: takeDown } = useLatestRun(
    async (signal, session: HubSession) => {
      await stopSharing(repo, session);
      // All here, not in onResult: forgetting the share takes this view away, and it is deleted even if the dialog has closed meanwhile.
      if (!signal.aborted) onClose();
      forgetShare(model.id);
      toast.success(`${model.name} is no longer shared`);
    },
    { onError: failed }
  );

  /** Both need the owner's sign-in, which a new tab doesn't have. */
  const signedIn = (then: (session: HubSession) => void) => {
    const session = hubSession();
    if (session?.username === owner) return then(session);
    if (session) forgetHubSession();
    setView({ at: "sign-in", problem: session ? `You signed in as ${session.username}, and this model belongs to ${owner}. Switch accounts on Hugging Face, then sign in again.` : undefined });
  };
  const copy = () =>
    void navigator.clipboard.writeText(link).then(
      () => toast.success("Link copied"),
      () => toast.error("Couldn't copy the link", { description: "Select it and copy it yourself." })
    );

  if (view.at === "confirm-stop" || view.at === "stopping") {
    const stopping = view.at === "stopping";
    return (
      <>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">Stop sharing {model.name}?</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            This deletes <span className="text-foreground">huggingface.co/{repo}</span>{" "}for good, and the link stops working. Forge can&apos;t take back copies people have already downloaded. The model on this device stays.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={stopping} onClick={() => setView({ at: "overview" })}>
            Keep sharing
          </Button>
          <Button
            variant="destructive"
            disabled={stopping}
            onClick={() =>
              signedIn((session) => {
                setView({ at: "stopping" });
                takeDown(session);
              })
            }
          >
            {stopping ? "Deleting…" : "Stop sharing"}
          </Button>
        </DialogFooter>
      </>
    );
  }

  const header = (
    <DialogHeader>
      <DialogTitle className="wrap-anywhere">{model.name} is shared</DialogTitle>
      <DialogDescription>Anyone with this link can run it in their browser. The files are in your own Hugging Face account.</DialogDescription>
    </DialogHeader>
  );
  if (view.at === "sign-in") {
    return (
      <SignIn header={header} problem={view.problem} onCancel={() => setView({ at: "overview" })} resume={{ modelId: model.id, page: wanted }}>
        <Point>Changing or deleting the shared copy needs your sign-in as {owner}.</Point>
        <Point>It stays in this tab, and is forgotten when you close it.</Point>
      </SignIn>
    );
  }
  if (view.at === "updating") return <Uploading header={header} share={view.share} note="Keep this tab open. Visitors get the old copy until all of the new one has arrived." onStop={stop} />;

  return (
    <>
      {header}
      <Stack gap="sm" className="min-w-0 overflow-y-auto">
        {view.problem && <Problem>{view.problem}</Problem>}
        <div className="flex items-center gap-x-2">
          <code className="min-w-0 flex-1 rounded-md border bg-muted p-stack-xs text-xs wrap-anywhere">{link}</code>
          <Button variant="outline" onClick={copy}>
            Copy link
          </Button>
        </div>
        <p>{changed ? "Your copy on this device has changes that visitors don't get yet." : "Visitors get the same copy as the one on this device."}</p>
        <a href={`https://huggingface.co/${repo}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-x-1 text-muted-foreground underline-offset-4 hover:underline">
          View on Hugging Face
          <ArrowUpRight2 aria-hidden className="size-3" />
        </a>
      </Stack>
      <DialogFooter>
        <Button variant="destructive" onClick={() => setView({ at: "confirm-stop" })}>
          Stop sharing…
        </Button>
        {changed ? (
          <Button
            onClick={() =>
              signedIn((session) => {
                setView({ at: "updating", share: 0 });
                update(page, session);
              })
            }
          >
            Update shared copy
          </Button>
        ) : (
          <Button onClick={onClose}>Done</Button>
        )}
      </DialogFooter>
    </>
  );
}
