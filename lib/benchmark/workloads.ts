import type { RunRecord } from "@/lib/browser-models/run-record";
import { taskSpec, type HfTask, type TASKS } from "@/lib/tasks";
import type { Model } from "@/lib/types";

/**
 * The fixed work of a standard run. Speeds are ranked against each other only
 * under one tag, so what a tag stands for never changes: to change the work,
 * add a new tag and point workloadFor() at it. verify:test holds the hash of
 * everything here, the files and the pipeline options included.
 */
export type Workload = Extract<RunRecord["origin"], { kind: "standard" }>["workload"];

/** Runs whose numbers are thrown away, then the ones that count. An odd number, so that a median is a value somebody measured. */
interface Repeats {
  warmUps: number;
  measured: number;
}

const PASSAGE = `The harbour at Vell had two clocks. The older one stood on the customs house and was wound every Monday by a man named Orrin Tace, who had done it for thirty-one years and had never once been thanked for it. The newer one hung over the fish market. It ran on electricity, it was lit at night, and it was wrong.

Nobody could agree on how wrong it was. The fishermen said four minutes, the ferry company said six, and the schoolteacher, who had measured it against a radio signal on three separate mornings, said that it depended on the weather. On cold days it ran slow and on warm days it caught up, so that by late summer it was sometimes, for an hour or so, exactly right.

In the spring of the year the new breakwater was finished, the town council decided that one of the clocks had to go. Two clocks that disagreed made Vell look careless, and the ferry company had written a letter about missed crossings: 14 in January, 9 in February and 22 in March. A vote was called for the first Thursday in May. Posters went up. The baker put a small wooden clock in his window with its hands set to noon and a card that read "Always right twice a day".

Orrin did not go to the meetings. He went on winding the old clock, oiling the bearing on the north side where the salt got in, and writing the date and the number of turns in a green notebook. When the schoolteacher came up the stairs to ask what he thought, he showed her the notebook instead of answering. She turned the pages for a long time. Every entry was the same length, except for one, eleven years earlier, which said only that the clock had stopped at 3:40 in the morning and that he had started it again before anyone woke up.

"You never told anyone," she said.

"Nobody asked what time it was," said Orrin.

On the night before the vote the wind came round to the east, the power failed along the whole front, and the light over the fish market went out.`;

export const CHAT_V1 = {
  workload: "chat-v1",
  warmUps: 1,
  measured: 3,
  prompt: `Read the story below, then continue it from where it stops. Keep the same tone and tell what happened during the night and at the vote.\n\n${PASSAGE}`,
  /** Decoded greedily, past any end of reply. */
  newTokens: 128,
} as const satisfies Repeats & Record<string, unknown>;

/** How many tokens a tokenizer may make of the prompt, chat template included, for its speed to compare. */
export const CHAT_PROMPT_TOKENS = { min: 256, max: 1_024 };

/** What a task's pipeline is given. `image` and `audio` are files this app serves. */
interface PlaygroundInput {
  image?: string;
  audio?: string;
  text?: string;
  labels?: string[];
  context?: string;
}

type PlaygroundTask = { [T in HfTask]: (typeof TASKS)[T] extends { surface: "playground" } ? T : never }[HfTask];

/** NASA photo AS11-40-5903 (public domain), 384 px. */
const IMAGE = "/benchmark/playground-v1/astronaut.jpg";
/** "The quick brown fox jumps over the lazy dog.", 16 kHz mono, from Windows speech synthesis. */
const SPEECH = "/benchmark/playground-v1/speech.wav";
const SENTENCE = "The new breakwater kept the harbour calm all winter, and the ferry from Vell arrived on time every morning.";

export const PLAYGROUND_V1 = {
  workload: "playground-v1",
  warmUps: 1,
  measured: 5,
  inputs: {
    "audio-classification": { audio: SPEECH },
    "automatic-speech-recognition": { audio: SPEECH },
    "background-removal": { image: IMAGE },
    "document-question-answering": { image: IMAGE, text: "What is in the picture?" },
    // Each model spells its mask token its own way, so no one text has work in it for all of them.
    "fill-mask": null,
    "image-classification": { image: IMAGE },
    "image-segmentation": { image: IMAGE },
    "image-to-image": { image: IMAGE },
    "image-to-text": { image: IMAGE },
    "object-detection": { image: IMAGE },
    "question-answering": { text: "Who wound the older clock?", context: PASSAGE },
    summarization: { text: PASSAGE },
    "text-classification": { text: SENTENCE },
    "text-to-audio": { text: SENTENCE },
    "text2text-generation": { text: SENTENCE },
    "token-classification": { text: SENTENCE },
    translation: { text: SENTENCE },
    "zero-shot-audio-classification": { audio: SPEECH, labels: ["a person speaking", "music", "a dog barking"] },
    "zero-shot-classification": { text: SENTENCE, labels: ["travel", "cooking", "politics"] },
    "zero-shot-image-classification": { image: IMAGE, labels: ["an astronaut", "a dog", "a city street"] },
    "zero-shot-object-detection": { image: IMAGE, labels: ["an astronaut", "a flag", "a dog"] },
  } satisfies Record<PlaygroundTask, PlaygroundInput | null>,
} as const satisfies Repeats & Record<string, unknown>;

export type StandardWork = Repeats &
  ({ workload: "chat-v1"; prompt: string; newTokens: number } | { workload: "playground-v1"; input: PlaygroundInput });

/** The standard run for a task, or null when it has none. */
export function workloadFor(task: HfTask): StandardWork | null {
  const { surface } = taskSpec(task);
  if (surface === "chat") return CHAT_V1;
  const input = surface === "playground" ? PLAYGROUND_V1.inputs[task as PlaygroundTask] : null;
  if (!input) return null;
  const { workload, warmUps, measured } = PLAYGROUND_V1;
  return { workload, warmUps, measured, input };
}

/** Only models that run in the browser measure this device. */
export const canBenchmark = (model: Model) => model.runtime === "browser" && workloadFor(model.task) !== null;

/** What a whole standard run took on an Intel gen-12lp laptop, load excluded. */
const MEASURED_MS = { "chat-v1": 50_000, "playground-v1": 9_000 };
/** A chat run is its reply and its prompt. On that laptop the two took this many times the reply alone. */
const CHAT_RUN_PER_REPLY = 1.55;

/** Roughly how long it takes, from the model's last speed on this device when there is one. */
export function estimateMs(
  work: StandardWork,
  last: { decodeTokensPerSecond?: number; inferenceMs?: number } | undefined
): { from: "this device" | "a laptop"; ms: number } {
  const runs = work.warmUps + work.measured;
  if (work.workload === "chat-v1" && last?.decodeTokensPerSecond) {
    return { from: "this device", ms: runs * (work.newTokens / last.decodeTokensPerSecond) * 1_000 * CHAT_RUN_PER_REPLY };
  }
  if (work.workload === "playground-v1" && last?.inferenceMs) return { from: "this device", ms: runs * last.inferenceMs };
  return { from: "a laptop", ms: MEASURED_MS[work.workload] };
}
