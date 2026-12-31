import { taskLabel, type HfTask } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/** What a shared model's repo on Hugging Face holds besides the model's own files. */

const SITE = "https://modelplayground.dev";

/** The address of a shared model on the site this page is on. */
export const sharedLink = (repo: string): string => `${window.location.origin}/m/${repo}`;

/** Tells Forge how to run the model. */
export const MANIFEST = "forge.json";
/** The page visitors test it on. A chat model has none. */
export const PAGE = "forge/page.tsx";

export const licences = [
  { id: "apache-2.0", name: "Apache 2.0", says: "Anyone may use, change and sell it, if they keep your notice." },
  { id: "mit", name: "MIT", says: "Anyone may use, change and sell it, if they keep your notice. Shorter than Apache 2.0." },
  { id: "cc-by-4.0", name: "CC BY 4.0", says: "Anyone may use and change it, if they credit you." },
  { id: "cc-by-nc-4.0", name: "CC BY-NC 4.0", says: "Anyone may use and change it, if they credit you and don't sell it." },
  { id: "other", name: "Another licence", says: "For a model built on one that has its own licence. Add its text on Hugging Face after publishing." },
  { id: "none", name: "Not sure", says: "Published without a licence. People can try it, but don't know what else they may do with it." },
] as const;
export type Licence = (typeof licences)[number]["id"];

const LONGEST_NAME = 96;

/** The nearest name Hugging Face takes for a repo: letters, digits, dashes, dots and underscores. */
export function repoName(name: string): string {
  return name
    .normalize("NFKD")
    // An accent, now a character of its own.
    .replace(/\p{M}/gu, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/\.{2,}/g, ".")
    .slice(0, LONGEST_NAME)
    .replace(/^[-.]+|[-.]+$/g, "")
    .replace(/\.git$/i, "");
}

/** Hugging Face's own word for a task, where it isn't Forge's. Null where it has none. */
const HUB_TASKS: Partial<Record<HfTask, string | null>> = {
  "background-removal": "image-segmentation",
  "text-to-audio": "text-to-speech",
  "text2text-generation": null,
  "zero-shot-audio-classification": null,
};

/** The files Forge writes beside the model's own. */
export function forgeFiles({ repo, model, licence, page }: { repo: string; model: Pick<Model, "task" | "dtype">; licence: Licence; page?: string }): Map<string, Blob> {
  const { task, dtype } = model;
  const hubTask = HUB_TASKS[task] === undefined ? task : HUB_TASKS[task];
  const card = [
    "---",
    ...(licence === "none" ? [] : [`license: ${licence}`]),
    "library_name: transformers.js",
    ...(hubTask ? [`pipeline_tag: ${hubTask}`] : []),
    "tags:",
    "- forge",
    "---",
    "",
    `# ${repo.split("/")[1]}`,
    "",
    `${taskLabel(task)}, in ONNX format. It was published from [Forge](${SITE}), which runs models in the browser.`,
    "",
    `**[Try it in your browser](${SITE}/m/${repo})**`,
    "",
  ].join("\n");
  const files = new Map([
    [MANIFEST, new Blob([`${JSON.stringify({ v: 1, task, dtype }, null, 2)}\n`])],
    ["README.md", new Blob([card])],
  ]);
  if (page) files.set(PAGE, new Blob([page]));
  return files;
}
