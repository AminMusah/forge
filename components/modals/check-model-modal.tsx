"use client";

import * as React from "react";
import { X } from "reicon-react";

import { Stack } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useModal } from "@/hooks/use-modal-store";
import { useOpenModel } from "@/hooks/use-open-model";
import { labelsOf } from "@/lib/browser-models";
import { useLatestRun } from "@/lib/lifetime";
import { checkExample, loadExamples, saveExamples, type Example, type Verdict } from "@/lib/model-check";
import { checkContract, openLabel, playgroundContract } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/** Shows how many of the user's own examples a local model gets right. The examples stay in this browser. */
export function CheckModelModal() {
  const { type, data, isOpen, onClose } = useModal();
  const model = isOpen && type === "checkModel" ? data.model : undefined;

  return (
    <Dialog open={model !== undefined} onOpenChange={(value) => !value && onClose()} disablePointerDismissal>
      <DialogContent className="max-h-[85vh] grid-rows-[auto_1fr_auto] overflow-hidden">
        {model && <CheckModel key={model.filesId} model={model} rerun={data.rerun === true} required={data.required === true} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

const KINDS = {
  image: { add: "Add pictures", accept: "image/*" },
  audio: { add: "Add recordings", accept: "audio/*" },
  text: { add: "Add a text", accept: undefined },
};

interface Row extends Example {
  id: string;
  /** An address for the picture, while the dialog is open. */
  preview?: string;
  verdict?: Verdict;
}

const isReady = ({ input, expected }: Row) => expected.trim() !== "" && (typeof input !== "string" || input.trim() !== "");

function CheckModel({ model, rerun, required, onClose }: { model: Model; rerun: boolean; required: boolean; onClose: () => void }) {
  const { onOpen } = useModal();
  const openModel = useOpenModel();
  const contract = checkContract(model.task)!;
  const kind = KINDS[playgroundContract(model.task).input];
  const [rows, setRows] = React.useState<Row[] | null>(null);
  const [labels, setLabels] = React.useState<string[]>([]);
  const [status, setStatus] = React.useState("");
  const [problem, setProblem] = React.useState<string | null>(null);
  const picker = React.useRef<HTMLInputElement>(null);
  const listId = React.useId();

  const [previews] = React.useState(() => new Set<string>());
  React.useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);
  const toRow = (example: Example): Row => {
    const preview = typeof example.input !== "string" && kind === KINDS.image ? URL.createObjectURL(example.input) : undefined;
    if (preview) previews.add(preview);
    return { ...example, id: crypto.randomUUID(), preview };
  };

  const { start: check, stop, running } = useLatestRun(
    async (signal, checked: Row[]) => {
      // The check is worth having even when the browser has no room to keep its examples.
      await saveExamples(model.id, checked).catch(() => {});
      for (const [i, row] of checked.entries()) {
        signal.throwIfAborted();
        const at = `Checking ${i + 1} of ${checked.length}`;
        setStatus(`${at}…`);
        const verdict = await checkExample(model, row, signal, (text) => !signal.aborted && setStatus(`${at}. ${text}`));
        signal.throwIfAborted();
        setRows((now) => now && now.map((one) => (one.id === row.id ? { ...one, verdict } : one)));
      }
    },
    { onError: (error) => setProblem(error instanceof Error ? error.message : String(error)) }
  );
  const checkAll = (all: Row[]) => {
    const cleared = all.map((row) => ({ ...row, verdict: undefined }));
    setRows(cleared);
    setProblem(null);
    setStatus("");
    check(cleared);
  };

  const { start: load } = useLatestRun(
    async () => ({ examples: await loadExamples(model.id), labels: model.filesId && contract.labelled ? await labelsOf({ filesId: model.filesId }) : [] }),
    {
      onResult: (loaded) => {
        setLabels(loaded.labels);
        const stored = loaded.examples.map(toRow);
        // Pictures can be added before the stored ones are read. They stay.
        const added = rows ?? [];
        if (rerun && stored.length > 0 && added.length === 0) checkAll(stored);
        else setRows([...stored, ...added]);
      },
      onError: () => setRows((now) => now ?? []),
    }
  );
  React.useEffect(() => load(), [load]);

  const add = (inputs: (File | string)[]) => setRows((now) => [...(now ?? []), ...inputs.map((input) => toRow({ input, expected: "" }))]);
  // A changed example has no result until it is checked again.
  const change = (id: string, to: Partial<Example>) => setRows((now) => now && now.map((row) => (row.id === id ? { ...row, ...to, verdict: undefined } : row)));

  const all = rows ?? [];
  const done = !running && all.length > 0 && all.every(({ verdict }) => verdict);
  const answered = done && all.some(({ verdict }) => verdict?.is !== "unusable");
  const matches = all.filter(({ verdict }) => verdict?.is === "match").length;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">Check {model.name}</DialogTitle>
        <DialogDescription>Add a few examples with the answer you expect, to see that it works here as it does for you. They stay on this device.</DialogDescription>
      </DialogHeader>

      <Stack gap="sm" className="min-w-0 overflow-y-auto">
        {all.length > 0 && (
          <ul className="grid gap-stack-xs">
            {all.map((row, i) => (
              <ExampleRow
                key={row.id}
                row={row}
                number={i + 1}
                listId={contract.labelled && labels.length > 0 ? listId : undefined}
                unknown={contract.labelled && labels.length > 0 && row.expected.trim() !== "" && !labels.some((label) => contract.matches(label, row.expected))}
                disabled={running}
                onChange={(to) => change(row.id, to)}
                onRemove={() => setRows(all.filter(({ id }) => id !== row.id))}
              />
            ))}
          </ul>
        )}
        <datalist id={listId}>
          {labels.map((label) => (
            <option key={label} value={label} />
          ))}
        </datalist>
        <input
          ref={picker}
          type="file"
          multiple
          accept={kind.accept}
          hidden
          aria-label="Example files"
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])];
            event.target.value = "";
            add(picked);
          }}
        />
        <Button size="sm" variant="outline" className="justify-self-start self-start" disabled={running || rows === null} onClick={() => (kind.accept ? picker.current?.click() : add([""]))}>
          {kind.add}
        </Button>
        <div role="status" className="wrap-anywhere">
          {running && <p className="text-muted-foreground">{status}</p>}
          {done && (
            <p className="font-medium">
              {matches} of {all.length} {matches === 1 && all.length === 1 ? "matches" : "match"}
            </p>
          )}
        </div>
        {required && !running && !answered && !problem && <p className="text-muted-foreground">Check at least one before you open it. Only its answers show whether the labels, size and scaling are right.</p>}
        {required && (problem || (done && matches < all.length)) && (
          <Stack gap="xs">
            <p className="text-muted-foreground">If the answers look wrong, the order of the labels or the colour scaling may be. To change them, pick the file again.</p>
            <Button size="sm" variant="outline" className="self-start" onClick={() => onOpen("openLocalModel", { model })}>
              Change settings
            </Button>
          </Stack>
        )}
        {problem && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {problem}
          </p>
        )}
      </Stack>

      <DialogFooter>
        {running ? (
          <Button variant="outline" onClick={stop}>
            Stop
          </Button>
        ) : (
          <>
            {(answered || !required) && (
              <Button
                variant={done ? "default" : "outline"}
                className={done ? "sm:order-last" : undefined}
                onClick={() => {
                  onClose();
                  openModel(model);
                }}
              >
                {done ? openLabel(model.task) : "Skip and open"}
              </Button>
            )}
            <Button variant={done ? "outline" : "default"} disabled={all.length === 0 || !all.every(isReady)} onClick={() => checkAll(all)}>
              {done ? "Check again" : "Check"}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function ExampleRow({
  row,
  number,
  listId,
  unknown,
  disabled,
  onChange,
  onRemove,
}: {
  row: Row;
  number: number;
  /** The model's labels, offered while typing. */
  listId?: string;
  /** The expected answer is none of the model's labels, so it can never match. */
  unknown: boolean;
  disabled: boolean;
  onChange: (to: Partial<Example>) => void;
  onRemove: () => void;
}) {
  const { input, expected, preview, verdict } = row;
  return (
    <li className="flex items-start gap-x-2 rounded-lg border bg-card p-stack-xs">
      {preview && <div role="img" aria-label={`Picture ${number}`} className="size-12 shrink-0 rounded-md bg-muted bg-cover bg-center" style={{ backgroundImage: `url(${preview})` }} />}
      <Stack gap="xs" className="min-w-0 flex-1">
        {typeof input === "string" ? (
          <textarea
            value={input}
            rows={2}
            disabled={disabled}
            aria-label={`Text ${number}`}
            placeholder="Text for the model"
            onChange={(event) => onChange({ input: event.target.value })}
            className="w-full rounded-md border border-input bg-input/20 px-2 py-1 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 dark:bg-input/30"
          />
        ) : (
          <span className="truncate text-xs text-muted-foreground">{input.name}</span>
        )}
        <Input value={expected} list={listId} disabled={disabled} aria-label={`Expected answer ${number}`} placeholder="Expected answer" onChange={(event) => onChange({ expected: event.target.value })} />
        {unknown && <p className="text-xs text-muted-foreground">Not one of this model&apos;s labels.</p>}
        {verdict?.is === "match" && <p className="text-xs wrap-anywhere">Match: {verdict.answer}</p>}
        {verdict?.is === "miss" && <p className="text-xs wrap-anywhere text-destructive">Miss: the model answered {verdict.answer ? `“${verdict.answer}”` : "nothing"}</p>}
        {verdict?.is === "unusable" && <p className="text-xs wrap-anywhere text-destructive">Not checked: {verdict.why}</p>}
      </Stack>
      <Button size="sm" variant="ghost" aria-label={`Remove example ${number}`} disabled={disabled} onClick={onRemove}>
        <X />
      </Button>
    </li>
  );
}
