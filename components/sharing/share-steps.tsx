"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { Check, Lock } from "reicon-react";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { useChatStore } from "@/hooks/use-chat-store";
import { latestVersion } from "@/hooks/use-share-store";
import { startSignIn, type PageRef } from "@/lib/sharing/hugging-face";

/** What sharing a model and managing a shared one have in common. */

export interface Page extends PageRef {
  code: string;
}

/** The version the user asked to share, or else the latest one: of the chat it was shared from, or of any with this model. */
export function findPage(modelId: string, wanted: PageRef | undefined, sharedFrom?: string): Page | null {
  const { chats } = useChatStore.getState();
  const chosen = wanted && chats.find(({ id }) => id === wanted.chatId);
  const version = chosen?.messages.find(({ id }) => id === wanted?.versionId);
  if (chosen && version) return { chatId: chosen.id, versionId: version.id, code: version.content };
  for (const chat of chats.filter((chat) => (sharedFrom ? chat.id === sharedFrom : chat.modelId === modelId))) {
    const latest = latestVersion(chat);
    if (latest) return { chatId: chat.id, versionId: latest.id, code: latest.content };
  }
  return null;
}

/** Reports an upload's progress a percent at a time, so the dialog isn't drawn again for every chunk. */
export function wholePercents(report: (share: number) => void): (share: number) => void {
  let last = -1;
  return (share) => {
    const percent = Math.floor(share * 100);
    if (percent <= last) return;
    last = percent;
    report(share);
  };
}

export function Point({ stays = false, children }: { stays?: boolean; children: React.ReactNode }) {
  const Icon = stays ? Lock : Check;
  return (
    <li className="flex items-start gap-x-2 text-muted-foreground">
      <Icon aria-hidden className="size-3.5 shrink-0 translate-y-0.5" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </li>
  );
}

export function Problem({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="wrap-anywhere text-destructive">
      {children}
    </p>
  );
}

/** Asks the user to sign in with Hugging Face, which leaves Forge and comes back to this dialog. */
export function SignIn({
  header,
  problem,
  resume,
  onCancel,
  children,
}: {
  header: React.ReactNode;
  problem?: string;
  resume: { modelId: string; page?: PageRef };
  onCancel: () => void;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [leaving, setLeaving] = React.useState(false);
  const { modelId, page } = resume;
  return (
    <>
      {header}
      <Stack gap="sm" className="min-w-0 overflow-y-auto">
        {problem && <Problem>{problem}</Problem>}
        <ul className="grid gap-stack-xs">{children}</ul>
      </Stack>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={leaving}
          onClick={() => {
            setLeaving(true);
            void startSignIn({ returnTo: pathname, modelId, page: page && { chatId: page.chatId, versionId: page.versionId } });
          }}
        >
          {leaving ? "Opening Hugging Face…" : "Sign in with Hugging Face"}
        </Button>
      </DialogFooter>
    </>
  );
}

export function Uploading({ header, share, note, onStop }: { header: React.ReactNode; share: number; note: string; onStop: () => void }) {
  const percent = Math.round(share * 100);
  return (
    <>
      {header}
      <Stack gap="xs">
        <p role="status">{percent === 0 ? "Preparing the files…" : percent < 100 ? `Uploading… ${percent}%` : "Finishing…"}</p>
        <div role="progressbar" aria-label="Uploading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full origin-left bg-primary transition-transform" style={{ transform: `scaleX(${share})` }} />
        </div>
        <p className="text-muted-foreground">{note}</p>
      </Stack>
      <DialogFooter>
        <Button variant="outline" onClick={onStop}>
          Stop
        </Button>
      </DialogFooter>
    </>
  );
}
