"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { ArrowUpRight2, Check, Lock } from "reicon-react";
import { toast } from "sonner";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useChatStore } from "@/hooks/use-chat-store";
import { useModal } from "@/hooks/use-modal-store";
import { useOpenModel } from "@/hooks/use-open-model";
import { rememberShare, useShare } from "@/hooks/use-share-store";
import { formatBytes, savedFiles } from "@/lib/browser-models";
import { useLatestRun } from "@/lib/lifetime";
import { hubSession, startSignIn, type HubSession, type PageRef } from "@/lib/sharing/hugging-face";
import { publish, PublishError, type Publication } from "@/lib/sharing/publish";
import { licences, repoName, sharedLink, type Licence } from "@/lib/sharing/repo";
import { openLabel, taskSpec } from "@/lib/tasks";
import type { Model } from "@/lib/types";

type SavedModel = Publication["model"];

/** Publishes one of the user's own models to their Hugging Face account. Closing it stops an upload and leaves nothing behind. */
export function ShareModelModal() {
  const { type, data, isOpen, onClose } = useModal();
  const model = isOpen && type === "shareModel" ? data.model : undefined;

  return (
    // A stray click beside the dialog would stop an upload of hundreds of megabytes.
    <Dialog open={model !== undefined} onOpenChange={(value) => !value && onClose()} disablePointerDismissal>
      <DialogContent className="max-h-[85vh] grid-rows-[auto_1fr_auto] overflow-hidden">
        {model?.filesId && <ShareModel key={model.filesId} model={model as SavedModel} page={data.page} problem={data.problem} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

interface Page extends PageRef {
  code: string;
}

/** The version the user asked to share, or the latest one they have of this model. */
function findPage(modelId: string, wanted: PageRef | undefined): Page | null {
  const { chats } = useChatStore.getState();
  for (const chat of wanted ? chats.filter(({ id }) => id === wanted.chatId) : chats.filter((chat) => chat.modelId === modelId)) {
    const version = chat.messages.findLast(({ id, role }) => role === "assistant" && (!wanted || id === wanted.versionId));
    if (version) return { chatId: chat.id, versionId: version.id, code: version.content };
  }
  return null;
}

type View = { at: "form"; problem?: string } | { at: "publishing"; share: number };

function ShareModel({ model, page: wanted, problem, onClose }: { model: SavedModel; page?: PageRef; problem?: string; onClose: () => void }) {
  const openModel = useOpenModel();
  const pathname = usePathname();
  const share = useShare(model.id);
  const [page] = React.useState(() => findPage(model.id, wanted));
  const [session, setSession] = React.useState<HubSession | null>(hubSession);
  const [signInProblem, setSignInProblem] = React.useState(problem);
  const [leaving, setLeaving] = React.useState(false);
  const [view, setView] = React.useState<View>({ at: "form" });
  const [name, setName] = React.useState(() => repoName(model.name));
  const [licence, setLicence] = React.useState<Licence | "">("");
  const [mine, setMine] = React.useState(false);
  const needsPage = taskSpec(model.task).surface === "playground" && !page;

  const { start: upload, stop } = useLatestRun(
    async (signal, publication: Publication, session: HubSession) => {
      try {
        const published = await publish(publication, session, {
          signal,
          // Whole percents, so the dialog isn't drawn again for every chunk.
          onProgress: (share) => setView((now) => (now.at === "publishing" && share - now.share < 0.01 && share < 1 ? now : { at: "publishing", share })),
        });
        // Here, not in onResult: the model is public even if the dialog has closed meanwhile.
        rememberShare(model.id, { ...published, filesId: model.filesId, versionId: page?.versionId });
      } catch (error) {
        if (error instanceof PublishError && error.leftover) {
          toast.error("A private, unfinished copy is still in your account", { description: `Delete ${error.leftover} on Hugging Face.` });
        }
        throw error;
      }
    },
    {
      onResult: () => setView({ at: "form" }),
      onStopped: () => setView({ at: "form" }),
      onError: (error) => {
        const problem = error instanceof PublishError ? error.problem : null;
        if (problem?.is === "signed-out") {
          setSession(null);
          setSignInProblem("Your sign-in has ended. Sign in again to publish.");
        }
        setView({
          at: "form",
          problem:
            problem?.is === "name-taken"
              ? "You already have a model with this name on Hugging Face. Choose another."
              : problem?.is === "failed"
                ? problem.says
                : error instanceof Error && !problem
                  ? error.message
                  : undefined,
        });
      },
    }
  );

  if (share) return <Shared repo={share.repo} name={model.name} onClose={onClose} />;

  const header = (
    <DialogHeader>
      <DialogTitle className="wrap-anywhere">Share {model.name}</DialogTitle>
      <DialogDescription>Publish it to your own Hugging Face account, so others can run it in their browser. You stay its owner.</DialogDescription>
    </DialogHeader>
  );

  if (needsPage) {
    return (
      <>
        {header}
        <p>People try your model on its test page, and it doesn&apos;t have one yet. Open it, make the page, and share it from there.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onClose();
              openModel(model);
            }}
          >
            {openLabel(model.task)}
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (!session) {
    return (
      <>
        {header}
        <Stack gap="sm" className="min-w-0 overflow-y-auto">
          {signInProblem && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {signInProblem}
            </p>
          )}
          <ul className="grid gap-stack-xs">
            <Point>Forge can create models in your account, and change only the ones it created.</Point>
            <Point>Your sign-in stays in this tab, and is forgotten when you close it.</Point>
            <Point>Nothing is published until you have filled in the next step.</Point>
          </ul>
        </Stack>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={leaving}
            onClick={() => {
              setLeaving(true);
              void startSignIn({ returnTo: pathname, modelId: model.id, page: page ? { chatId: page.chatId, versionId: page.versionId } : undefined });
            }}
          >
            {leaving ? "Opening Hugging Face…" : "Sign in with Hugging Face"}
          </Button>
        </DialogFooter>
      </>
    );
  }

  if (view.at === "publishing") {
    const percent = Math.round(view.share * 100);
    return (
      <>
        {header}
        <Stack gap="xs">
          <p role="status">{percent === 0 ? "Preparing the files…" : percent < 100 ? `Uploading… ${percent}%` : "Finishing…"}</p>
          <div role="progressbar" aria-label="Uploading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full origin-left bg-primary transition-transform" style={{ transform: `scaleX(${view.share})` }} />
          </div>
          <p className="text-muted-foreground">Keep this tab open. It stays private until everything has arrived.</p>
        </Stack>
        <DialogFooter>
          <Button variant="outline" onClick={stop}>
            Stop
          </Button>
        </DialogFooter>
      </>
    );
  }

  const repo = repoName(name);
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (!repo || !licence || !mine) return;
        setView({ at: "publishing", share: 0 });
        upload({ model, name: repo, licence, page: page?.code }, session);
      }}
    >
      {header}
      <Stack gap="sm" className="min-w-0 overflow-y-auto">
        {view.problem && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {view.problem}
          </p>
        )}
        <label className="grid gap-stack-xs">
          <span className="font-medium">Public name</span>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
          <span className="wrap-anywhere text-muted-foreground">{repo ? `huggingface.co/${session.username}/${repo}` : "Use letters or digits."}</span>
        </label>
        <label className="grid gap-stack-xs">
          <span className="font-medium">Licence</span>
          <select
            value={licence}
            onChange={(event) => setLicence(event.target.value as Licence)}
            className="h-7 w-full rounded-md border border-input bg-input/20 px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 dark:bg-input/30"
          >
            {!licence && <option value="">Choose what others may do with it</option>}
            {licences.map(({ id, name }) => (
              <option key={id} value={id} className="bg-popover text-popover-foreground">
                {name}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground">
            {licences.find(({ id }) => id === licence)?.says ?? "If you built it on someone else's model, use the licence of that one."}
          </span>
        </label>
        <Stack gap="xs">
          <span className="font-medium">Becomes public</span>
          <ul className="grid gap-stack-xs">
            <Point>
              The model&apos;s files, labels and settings
              <Size filesId={model.filesId} />
            </Point>
            {page && <Point>The page people test it on, and its code</Point>}
            <Point stays>Your example pictures and expected answers stay on this device</Point>
          </ul>
        </Stack>
        <label className="flex items-start gap-x-2">
          <input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} className="size-4 shrink-0 accent-primary" />
          <span>I made this model, or have the right to share it.</span>
        </label>
      </Stack>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={!repo || !licence || !mine} className="min-w-0">
          <span className="truncate">Publish to huggingface.co/{session.username}</span>
        </Button>
      </DialogFooter>
    </form>
  );
}

function Point({ stays = false, children }: { stays?: boolean; children: React.ReactNode }) {
  const Icon = stays ? Lock : Check;
  return (
    <li className="flex items-start gap-x-2 text-muted-foreground">
      <Icon aria-hidden className="size-3.5 shrink-0 translate-y-0.5" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </li>
  );
}

function Size({ filesId }: { filesId: string }) {
  const [bytes, setBytes] = React.useState<number | null>(null);
  const { start } = useLatestRun(async () => [...(await savedFiles(filesId)).values()].reduce((sum, { size }) => sum + size, 0), { onResult: setBytes });
  React.useEffect(() => start(), [start]);
  return bytes === null ? null : ` (${formatBytes(bytes)})`;
}

function Shared({ repo, name, onClose }: { repo: string; name: string; onClose: () => void }) {
  const link = sharedLink(repo);
  const copy = () =>
    void navigator.clipboard.writeText(link).then(
      () => toast.success("Link copied"),
      () => toast.error("Couldn't copy the link", { description: "Select it and copy it yourself." })
    );

  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">{name} is shared</DialogTitle>
        <DialogDescription>Anyone with this link can run it in their browser. The files are in your own Hugging Face account.</DialogDescription>
      </DialogHeader>
      <code className="rounded-md border bg-muted p-stack-xs text-xs wrap-anywhere">{link}</code>
      <DialogFooter>
        <Button variant="outline" nativeButton={false} render={<a href={`https://huggingface.co/${repo}`} target="_blank" rel="noreferrer" />}>
          View on Hugging Face
          <ArrowUpRight2 />
        </Button>
        <Button variant="outline" onClick={onClose}>
          Done
        </Button>
        <Button onClick={copy}>Copy link</Button>
      </DialogFooter>
    </>
  );
}
