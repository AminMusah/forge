"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight2, Lock } from "reicon-react";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useChatStore } from "@/hooks/use-chat-store";
import { modelById, openModel, selectModel } from "@/hooks/use-model-store";
import { dropOtherVersions, formatBytes, mayNotFit } from "@/lib/browser-models";
import { useHasWebGPU } from "@/lib/client-env";
import { useLatestRun } from "@/lib/lifetime";
import { findShared, type Lookup, type SharedModel } from "@/lib/sharing/shared-model";
import { taskLabel, taskSpec } from "@/lib/tasks";

type View = Lookup | { found: "looking" } | { found: "unreachable" };

/** The chat a visitor already has with this model, if they have tried it. */
const triedIn = (modelId: string) => useChatStore.getState().chats.find((chat) => chat.modelId === modelId)?.id;

/**
 * What a shared link opens. It says what the model is and what running it takes.
 * Nothing is downloaded and nothing is added to the visitor's Forge before Try it.
 * Someone who has tried this version goes straight back to it.
 */
export function SharedModelPage({ repo }: { repo: string }) {
  const router = useRouter();
  const ready = useChatStore((s) => s.hasHydrated);
  const [view, setView] = React.useState<View>({ found: "looking" });

  const { start: look } = useLatestRun((signal) => findShared(repo, signal), {
    onResult: (lookup) => {
      const model = lookup.found === "shared" ? lookup.shared.model : null;
      const chat = model && modelById(model.id)?.revision === model.revision && triedIn(model.id);
      if (chat) router.replace(`/c/${chat}`);
      else setView(lookup);
    },
    onError: () => {
      // Its files are on this device already, so it runs without a connection.
      const chat = modelById(repo)?.revision && triedIn(repo);
      if (chat) router.replace(`/c/${chat}`);
      else setView({ found: "unreachable" });
    },
  });
  React.useEffect(() => {
    if (ready) look();
  }, [ready, look]);

  if (view.found === "shared") return <Intro shared={view.shared} />;
  if (view.found === "looking") {
    return (
      <Message title="Opening the shared model" says="Asking Hugging Face what it is.">
        <Spinner className="order-first size-5 text-muted-foreground" />
      </Message>
    );
  }
  if (view.found === "unreachable") {
    return (
      <Message title="Couldn't reach Hugging Face" says="The model is stored there. Check your connection and try again.">
        <Button
          onClick={() => {
            setView({ found: "looking" });
            look();
          }}
        >
          Try again
        </Button>
      </Message>
    );
  }
  return (
    <Message
      {...(view.found === "nothing"
        ? { title: "This model is no longer shared", says: "Its owner has removed it, or the link has a mistake in it." }
        : { title: "This model wasn't shared from Forge", says: "It is on Hugging Face, but without what Forge needs to run it from a link." })}
    >
      <Button nativeButton={false} render={<Link href="/models" />}>
        Find another model
      </Button>
    </Message>
  );
}

function Message({ title, says, children }: { title: string; says: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center gap-stack-sm px-4 py-page-y text-center">
      <h1 className="text-lg font-semibold">{title}</h1>
      <p role="status" className="text-sm text-muted-foreground">
        {says}
      </p>
      {children}
    </div>
  );
}

function Intro({ shared: { model, owner, bytes, licence, page } }: { shared: SharedModel }) {
  const router = useRouter();
  const webgpu = useHasWebGPU();
  // An earlier version: this visitor has tried the model before its owner changed it.
  const [updated] = React.useState(() => modelById(model.id)?.revision !== undefined && triedIn(model.id) !== undefined);

  const open = () => {
    openModel(model);
    selectModel(model.id);
    void dropOtherVersions(model.id, model.revision);
    const { createSharedChat, createEmptyChat } = useChatStore.getState();
    const chat = page === undefined ? createEmptyChat(model.id) : createSharedChat(`${taskLabel(model.task)} playground for ${model.name}`, model.id, page);
    router.replace(`/c/${chat}`);
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center px-4 py-page-y">
      <Stack gap="sm" className="rounded-xl border bg-card p-stack-md text-card-foreground">
        <div>
          <h1 className="text-lg font-semibold wrap-anywhere">{model.name}</h1>
          <p className="text-sm wrap-anywhere text-muted-foreground">Shared by {owner}</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-stack-xs text-sm">
          <dt className="text-muted-foreground">What it does</dt>
          <dd className="text-right">{taskLabel(model.task)}</dd>
          <dt className="text-muted-foreground">Download</dt>
          <dd className="text-right">{formatBytes(bytes)}</dd>
          <dt className="text-muted-foreground">Licence</dt>
          <dd className="text-right wrap-anywhere">{licence}</dd>
        </dl>
        {mayNotFit(bytes) && <p className="text-sm">This is a large model for this device, so it may run out of memory.</p>}
        {updated && <p className="text-sm">Its owner has updated it since you last opened it, so it downloads again.</p>}
        <p className="flex items-start gap-x-2 text-sm text-muted-foreground">
          <Lock aria-hidden className="size-4 shrink-0 translate-y-0.5" />
          <span>Runs on your device. What you give it isn&apos;t sent anywhere.</span>
        </p>
        {webgpu === false ? (
          <p role="alert" className="text-sm font-medium">
            This browser can&apos;t run it. Open it in Chrome or Edge.
          </p>
        ) : (
          <Button size="lg" disabled={!webgpu} onClick={open}>
            {taskSpec(model.task).surface === "chat" ? "Try it in a chat" : "Try it"}
          </Button>
        )}
        <a
          href={`https://huggingface.co/${model.id}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center justify-center gap-x-1 text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          View or report it on Hugging Face
          <ArrowUpRight2 aria-hidden className="size-3.5" />
        </a>
      </Stack>
    </div>
  );
}
