"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useChatStore } from "@/hooks/use-chat-store";
import { useModal } from "@/hooks/use-modal-store";
import { modelById } from "@/hooks/use-model-store";
import { useClientSnapshot } from "@/lib/client-env";
import { useLatestRun } from "@/lib/lifetime";
import { finishSignIn, type SignInAnswer } from "@/lib/sharing/hugging-face";

/** Where Hugging Face sends the user back to. It returns them to what they were sharing. */
export default function HuggingFaceReturnPage() {
  const router = useRouter();
  const { onOpen } = useModal();
  const answer = useClientSnapshot<string | null>(() => window.location.search, null);
  const ready = useChatStore((s) => s.hasHydrated);
  const [problem, setProblem] = React.useState<string | null>(null);

  const { start: finish } = useLatestRun((signal, query: string): Promise<SignInAnswer> => finishSignIn(new URLSearchParams(query), signal), {
    onResult: (result) => {
      const { resume } = result;
      const model = modelById(resume?.modelId);
      if (resume && model) {
        router.replace(resume.returnTo);
        onOpen("shareModel", { model, page: resume.page, problem: result.ok ? undefined : result.why });
      } else setProblem(result.ok ? "The model you were sharing is no longer on this device." : result.why);
    },
    onError: (error) => setProblem(error instanceof Error ? error.message : String(error)),
  });
  React.useEffect(() => {
    if (ready && answer !== null) finish(answer);
  }, [ready, answer, finish]);

  return (
    <div className="mx-auto flex h-full max-w-sm flex-col items-center justify-center gap-stack-sm px-4 py-page-y text-center">
      {problem ? (
        <>
          <h1 className="text-lg font-semibold">Couldn&apos;t sign you in</h1>
          <p role="alert" className="text-sm text-muted-foreground">
            {problem}
          </p>
          <Button nativeButton={false} render={<Link href="/models/downloaded" />}>Back to your models</Button>
        </>
      ) : (
        <>
          <Spinner className="size-5 text-muted-foreground" />
          <h1 className="text-lg font-semibold">Signing you in</h1>
          <p role="status" className="text-sm text-muted-foreground">
            Then you&apos;re back at the model you were sharing.
          </p>
        </>
      )}
    </div>
  );
}
