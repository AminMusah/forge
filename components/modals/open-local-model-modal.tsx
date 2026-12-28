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
  BARE_FILE,
  BARE_TASK,
  bareVersion,
  dropOldCopies,
  formatBytes,
  mayNotFit,
  readBareClassifier,
  readFolder,
  savedBareSettings,
  saveLocalFiles,
  scalings,
  versionsFor,
  type BareClassifier,
  type BareSettings,
  type LocalFolder,
  type LocalVersion,
  type Scaling,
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
  /** `before` is what the user said about the file this one replaces. */
  | { at: "describe"; classifier: BareClassifier; before: BareSettings | null }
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
  const singleInput = React.useRef<HTMLInputElement>(null);

  const { start: read, running: reading } = useLatestRun((_signal, picked: File[]) => readFolder(picked), {
    onResult: (answer) => setView(answer.ok ? { at: "review", folder: answer.folder } : { at: "pick", why: answer.why }),
    onError: () => setView({ at: "pick", why: "The files in this folder couldn't be read. Pick the folder again." }),
  });

  const { start: readSingle, running: readingSingle } = useLatestRun(
    async (_signal, file: File) => ({ answer: await readBareClassifier(file), before: replacing?.filesId ? await savedBareSettings(replacing.filesId) : null }),
    {
      onResult: ({ answer, before }) => setView(answer.ok ? { at: "describe", classifier: answer.classifier, before } : { at: "pick", why: answer.why }),
      onError: () => setView({ at: "pick", why: "This file couldn't be read. Pick it again." }),
    }
  );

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
      return { model, examples: (await loadExamples(model.id)).length, required: choice.described === true };
    },
    {
      onResult: ({ model, examples, required }) => {
        if (replacing) {
          toast.success(`${model.name} now uses the new files`);
          if (examples > 0 || required) onOpen("checkModel", { model, rerun: true, required });
          else onClose();
        } else if (checkContract(model.task)) {
          // First, so closing the check leaves a model the user can find again.
          rememberModel(model);
          onOpen("checkModel", { model, required });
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

      <input
        ref={singleInput}
        type="file"
        accept={BARE_FILE}
        hidden
        aria-label="Single model file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) readSingle(file);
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
            <p className="text-muted-foreground">Only have an .onnx file? That works for an image classifier: you tell Forge its labels and how it takes pictures.</p>
            <Button size="sm" variant="outline" className="self-start" onClick={() => singleInput.current?.click()} disabled={reading || readingSingle}>
              {readingSingle ? "Reading…" : "Choose a single file"}
            </Button>
            {webgpu === false && <p>This browser has no WebGPU, so models can&apos;t run in it. Update it first.</p>}
          </Stack>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => input.current?.click()} disabled={reading || readingSingle}>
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

      {shown.at === "describe" && (
        <Describe
          classifier={shown.classifier}
          before={shown.before}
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
  /** The user described the model, so nothing but a check says the description is right. */
  described?: boolean;
}

/** One label a line, or all on one line with commas. */
function labelsIn(text: string): string[] {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length === 1 ? lines[0].split(",").map((label) => label.trim()).filter(Boolean) : lines;
}

/** The numbers a model gives its answers as, each with its label: the first few and the last. */
function numbered(labels: readonly string[]): string {
  const all = labels.map((label, i) => `${i} = ${label}`);
  return all.length > 6 ? [...all.slice(0, 4), "…", all.at(-1)].join(", ") : all.join(", ");
}

const isSize = (text: string) => /^[1-9]\d{0,3}$/.test(text.trim());

function Describe({
  classifier,
  before,
  replacing,
  onBack,
  onSave,
}: {
  classifier: BareClassifier;
  before: BareSettings | null;
  replacing?: Model;
  onBack: () => void;
  onSave: (choice: Choice) => void;
}) {
  const [name, setName] = React.useState(replacing?.name ?? classifier.name);
  const [labelText, setLabelText] = React.useState(before?.labels.join("\n") ?? "");
  const [width, setWidth] = React.useState(String(classifier.width ?? before?.width ?? 224));
  const [height, setHeight] = React.useState(String(classifier.height ?? before?.height ?? 224));
  const [scaling, setScaling] = React.useState<Scaling>(before?.scaling ?? "zero-to-one");

  const labels = labelsIn(labelText);
  const wrongCount = classifier.labels !== null && labels.length > 0 && labels.length !== classifier.labels;
  const ready = labels.length > 1 && !wrongCount && isSize(width) && isSize(height);

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        const version = bareVersion(classifier, { labels, width: Number(width), height: Number(height), scaling });
        onSave({ name: name.trim() || classifier.name, task: BARE_TASK, version, described: true });
      }}
    >
      <Stack gap="sm" className="min-w-0 overflow-y-auto">
        {!replacing && (
          <label className="grid gap-stack-xs">
            <span className="font-medium">Name</span>
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        )}
        <label className="grid gap-stack-xs">
          <span className="font-medium">Labels</span>
          <textarea
            value={labelText}
            rows={4}
            placeholder={"One a line, in the order you trained with"}
            onChange={(event) => setLabelText(event.target.value)}
            className="w-full rounded-md border border-input bg-input/20 px-2 py-1 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 dark:bg-input/30"
          />
          <span className={wrongCount ? "text-destructive" : "text-muted-foreground"}>
            {classifier.labels === null
              ? "The file doesn't say how many it needs."
              : wrongCount
                ? `The model tells ${classifier.labels} labels apart, and here ${labels.length === 1 ? "is 1" : `are ${labels.length}`}.`
                : `The model tells ${classifier.labels} labels apart.`}
          </span>
          <span className="wrap-anywhere text-muted-foreground">
            {labels.length > 0 ? `Its answers will read: ${numbered(labels)}` : "Start with the label of answer 0, then 1, and so on."}
          </span>
        </label>
        <div className="grid gap-stack-xs">
          <span className="font-medium">Picture size</span>
          <div className="flex items-center gap-x-2">
            <Input aria-label="Width" inputMode="numeric" value={width} disabled={classifier.width !== null} onChange={(event) => setWidth(event.target.value)} />
            <span>×</span>
            <Input aria-label="Height" inputMode="numeric" value={height} disabled={classifier.height !== null} onChange={(event) => setHeight(event.target.value)} />
          </div>
          <span className="text-muted-foreground">
            {classifier.width !== null && classifier.height !== null ? "Taken from the file. " : "The size you trained with. "}Pictures are stretched to it.
          </span>
        </div>
        <label className="grid gap-stack-xs">
          <span className="font-medium">Colour scaling</span>
          <select value={scaling} onChange={(event) => setScaling(event.target.value as Scaling)} className={SELECT}>
            {scalings.map(({ id, says }) => (
              <option key={id} value={id} className="bg-popover text-popover-foreground">
                {says}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground">What your training code did to the colours. If the model scales them itself, choose 0 to 255.</span>
        </label>
        <p className="text-muted-foreground">
          Saves a copy of {formatBytes(classifier.file.size)} in this browser.
          {mayNotFit(classifier.file.size) && " This is a large model for this device, so it may run out of memory."}
        </p>
      </Stack>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={!ready}>
          {replacing ? "Replace files" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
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
