"use client";

import * as React from "react";
import { toast } from "sonner";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useCodegenProviderStore } from "@/hooks/use-codegen-provider-store";
import { useModal } from "@/hooks/use-modal-store";
import { openModel as rememberModel, replaceLocalModel } from "@/hooks/use-model-store";
import { useOpenModel } from "@/hooks/use-open-model";
import { useTokenStore } from "@/hooks/use-token-store";
import {
  dropOldCopies,
  formatBytes,
  mayNotFit,
  readFolder,
  saveLocalFiles,
  versionsFor,
  type LocalFolder,
  type LocalVersion,
} from "@/lib/browser-models";
import { useHasWebGPU } from "@/lib/client-env";
import { useLatestRun } from "@/lib/lifetime";
import { loadExamples } from "@/lib/model-check";
import { checkContract, hfTasks, openLabel, taskLabel, taskSpec, type HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/** Opens a model from a folder on the user's computer, or gives one already here new files. Closing it stops a save and leaves nothing behind. */
export function OpenLocalModelModal() {
  const { type, data, isOpen, onClose } = useModal();
  const open = isOpen && type === "openLocalModel";

  return (
    // A stray click beside the dialog would stop a save of hundreds of megabytes.
    <Dialog open={open} onOpenChange={(value) => !value && onClose()} disablePointerDismissal>
      <DialogContent className="max-h-[85vh] grid-rows-[auto_1fr_auto] overflow-hidden">
        {open && <OpenLocalModel key={data.model?.id} replacing={data.model} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

const RUNNABLE = hfTasks.filter((task) => taskSpec(task).surface !== null);
const SELECT = "h-7 w-full rounded-md border border-input bg-input/20 px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 dark:bg-input/30";

type View =
  | { at: "needs-key" }
  | { at: "pick"; why?: string }
  | { at: "review"; folder: LocalFolder }
  | { at: "saving"; share: number };

function OpenLocalModel({ replacing, onClose }: { replacing?: Model; onClose: () => void }) {
  const { onOpen } = useModal();
  const openModel = useOpenModel();
  const webgpu = useHasWebGPU();
  const hasProvider = useCodegenProviderStore((s) => s.hasProvider);
  const hasToken = useTokenStore((s) => s.hasToken);
  // Null while the server is still asked. A model already here has its page.
  const keyless = !replacing && hasProvider === false && hasToken === false;
  const [view, setView] = React.useState<View>({ at: "needs-key" });
  const shown: View = view.at === "needs-key" && !keyless ? { at: "pick" } : view;
  const input = React.useRef<HTMLInputElement>(null);

  const { start: read, running: reading } = useLatestRun((_signal, picked: File[]) => readFolder(picked), {
    onResult: (answer) => setView(answer.ok ? { at: "review", folder: answer.folder } : { at: "pick", why: answer.why }),
    onError: () => setView({ at: "pick", why: "The files in this folder couldn't be read. Pick the folder again." }),
  });

  const { start: save, stop } = useLatestRun(
    async (signal, choice: Choice) => {
      const saved = await saveLocalFiles(choice.version.files, {
        signal,
        modelId: replacing?.id,
        // Whole percents: a chunk is 64 KB, and each would draw the dialog again.
        onProgress: (share) => setView((now) => (now.at === "saving" && share - now.share < 0.01 && share < 1 ? now : { at: "saving", share })),
      });
      const model: Model = {
        id: saved.modelId,
        filesId: saved.filesId,
        name: choice.name,
        description: "Only on this device",
        task: choice.task,
        runtime: "browser",
        dtype: choice.version.dtype,
      };
      if (replacing) {
        replaceLocalModel(model);
        await dropOldCopies(saved);
      }
      return { model, examples: (await loadExamples(model.id)).length };
    },
    {
      onResult: ({ model, examples }) => {
        if (replacing) {
          toast.success(`${model.name} now uses the new files`);
          if (examples > 0) onOpen("checkModel", { model, rerun: true });
          else onClose();
        } else if (checkContract(model.task)) {
          // First, so closing the check leaves a model the user can find again.
          rememberModel(model);
          onOpen("checkModel", { model });
        } else {
          onClose();
          openModel(model);
        }
      },
      onError: (error) => setView({ at: "pick", why: error instanceof Error ? error.message : String(error) }),
    }
  );

  const cancel = () => {
    stop();
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{replacing ? "Replace files" : "Open your own model"}</DialogTitle>
        <DialogDescription>
          {replacing ? `${replacing.name} keeps its chats and pages, and runs from the new files.` : "Pick the folder with your ONNX model. Its files and name stay on this device."}
        </DialogDescription>
      </DialogHeader>

      <input
        ref={input}
        type="file"
        multiple
        // React has no type for this one. Where a browser can't pick folders, it picks files.
        {...{ webkitdirectory: "" }}
        hidden
        aria-label="Model folder"
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])];
          // The same folder can be picked again after it was fixed.
          event.target.value = "";
          if (picked.length > 0) read(picked);
        }}
      />

      {shown.at === "needs-key" && (
        <>
          <p>
            A chat model works straight away. For any other model, an AI writes the page you test it on, and that needs your Hugging Face token or a
            provider of your own. The AI is told the task, not your model.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setView({ at: "pick" })}>
              Continue without
            </Button>
            <Button onClick={() => onOpen("providers")}>Add a token or provider</Button>
          </DialogFooter>
        </>
      )}

      {shown.at === "pick" && (
        <>
          <Stack gap="sm" className="min-w-0 overflow-y-auto">
            {shown.why && (
              <p role="alert" className="wrap-anywhere text-destructive">
                {shown.why}
              </p>
            )}
            <p className="text-muted-foreground">
              The folder needs the .onnx file and the settings saved with it, such as config.json. For a PyTorch or TensorFlow model from the
              Transformers library, this command makes one:
            </p>
            <code className="rounded-md border bg-muted p-stack-xs text-xs wrap-anywhere">optimum-cli export onnx --model ./my-model ./my-model-onnx</code>
            {webgpu === false && <p>This browser has no WebGPU, so models can&apos;t run in it. Update it first.</p>}
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => input.current?.click()} disabled={reading}>
              {reading ? "Reading…" : shown.why ? "Choose another folder" : "Choose folder"}
            </Button>
          </DialogFooter>
        </>
      )}

      {shown.at === "review" && (
        <Review
          folder={shown.folder}
          replacing={replacing}
          onBack={() => setView({ at: "pick" })}
          onSave={(choice) => {
            setView({ at: "saving", share: 0 });
            save(choice);
          }}
        />
      )}

      {shown.at === "saving" && (
        <>
          <Stack gap="xs">
            <p role="status">Saving in this browser…</p>
            <div
              role="progressbar"
              aria-label="Saving"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(shown.share * 100)}
              className="h-1.5 overflow-hidden rounded-full bg-muted"
            >
              <div className="h-full origin-left bg-primary" style={{ transform: `scaleX(${shown.share})` }} />
            </div>
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={cancel}>
              Cancel
            </Button>
          </DialogFooter>
        </>
      )}
    </>
  );
}

interface Choice {
  name: string;
  task: HfTask;
  version: LocalVersion;
}

function Review({ folder, replacing, onBack, onSave }: { folder: LocalFolder; replacing?: Model; onBack: () => void; onSave: (choice: Choice) => void }) {
  const [name, setName] = React.useState(replacing?.name ?? folder.name);
  const [task, setTask] = React.useState<HfTask | null>(replacing?.task ?? folder.suggested);
  const [checked, setChecked] = React.useState<{ task: HfTask; answer: Awaited<ReturnType<typeof versionsFor>> } | null>(null);
  const [picked, setPicked] = React.useState<string | null>(null);

  const { start: check } = useLatestRun(async (_signal, task: HfTask) => ({ task, answer: await versionsFor(task, folder) }), {
    onResult: setChecked,
    onError: (error) => task && setChecked({ task, answer: { ok: false, why: error instanceof Error ? error.message : String(error) } }),
  });
  React.useEffect(() => {
    if (task) check(task);
  }, [task, check]);

  const answer = checked?.task === task ? checked?.answer : undefined;
  const versions = answer?.ok ? answer.versions : [];
  const version = versions.find(({ dtype }) => dtype === (picked ?? replacing?.dtype)) ?? versions[0];

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (task && version) onSave({ name: name.trim() || folder.name, task, version });
      }}
    >
      <Stack gap="sm" className="min-w-0 overflow-y-auto">
        {!replacing && (
          <>
            <label className="grid gap-stack-xs">
              <span className="font-medium">Name</span>
              <Input value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="grid gap-stack-xs">
              <span className="font-medium">What it does</span>
              <select value={task ?? ""} onChange={(event) => setTask(event.target.value as HfTask)} className={SELECT}>
                {task === null && <option value="">Choose a task</option>}
                {RUNNABLE.map((option) => (
                  <option key={option} value={option} className="bg-popover text-popover-foreground">
                    {taskLabel(option)}
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground">
                {folder.suggested === null
                  ? "Its config.json doesn't say what the model is for."
                  : task === folder.suggested
                    ? "Taken from its config.json. Change it if it's wrong."
                    : `Its config.json suggests ${taskLabel(folder.suggested)}.`}
              </span>
            </label>
          </>
        )}
        {versions.length > 1 && (
          <label className="grid gap-stack-xs">
            <span className="font-medium">Version</span>
            <select value={version.dtype} onChange={(event) => setPicked(event.target.value)} className={SELECT}>
              {versions.map(({ dtype, bytes }) => (
                <option key={dtype} value={dtype} className="bg-popover text-popover-foreground">
                  {dtype} · {formatBytes(bytes)}
                </option>
              ))}
            </select>
            <span className="text-muted-foreground">Smaller versions need less memory, and can be less accurate. Only the one you choose is saved.</span>
          </label>
        )}
        <div role="status">
          {task && !answer && <p className="text-muted-foreground">Checking the files…</p>}
          {answer && !answer.ok && <p className="wrap-anywhere text-destructive">{answer.why}</p>}
          {version && (
            <p className="text-muted-foreground">
              Saves a copy of {formatBytes(version.bytes)} in this browser. Keep your own files too: a browser can clear what it saved.
              {mayNotFit(version.bytes) && " This is a large model for this device, so it may run out of memory."}
            </p>
          )}
        </div>
      </Stack>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={!version}>
          {replacing ? "Replace files" : task && checkContract(task) ? "Save" : `Save and ${task ? openLabel(task).toLowerCase() : "open"}`}
        </Button>
      </DialogFooter>
    </form>
  );
}
