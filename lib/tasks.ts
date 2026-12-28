import type { Dtype, DtypePlan } from "@/lib/browser-models";
import {
  array,
  nullable,
  number,
  object,
  rule,
  string,
  typed,
  type Shape,
  type TypedArrayName,
} from "@/lib/output-shape";
import type { Model } from "@/lib/types";

/**
 * Every Hugging Face task Forge knows (the Hub's `pipeline_tag` vocabulary) and
 * everything Forge does differently per task. A per-task difference written
 * anywhere else is invisible to the task's other readers (worker, download
 * size, codegen prompt, UI labels), which is how worker output drifted from
 * what the prompt promised (639640c, 12d5aab). forge/no-task-name-branch keeps
 * it here.
 */

/** What a generated playground is told about its model, and what the worker does to honour it. */
export interface PlaygroundContract {
  /** The primary input. The worker decodes it (image → RawImage). */
  input: "image" | "audio" | "text";
  /** Replaces the default input instruction when the task needs more than one input. */
  inputHint?: string;
  /** The output, as the codegen prompt shows it and as the worker checks every run against it. */
  shape: Shape;
  /** One sentence of art direction for the generated UI. */
  hint: string;
  /** Pipeline options merged under the caller's own. */
  runDefaults?: Readonly<Record<string, unknown>>;
  /** Turns the pipeline's native return into `shape`, for pipelines whose return varies with the call. */
  adaptOutput?: (raw: unknown) => unknown;
}

/** Settings a pipeline reads beside the model: what turns text into ids, and what prepares an image or a sound. */
export type SettingsKind = "tokenizer" | "preprocessor";

/** How a model someone opens from their own files is told to be for this task. */
export interface LocalContract {
  /** Endings of the class names in config.json's `architectures` that say so. The longest match wins. */
  heads: readonly string[];
  needs: readonly SettingsKind[];
}

/** How a model's answer is compared with the one a person expects. Only tasks with one right answer have it. */
export interface CheckContract {
  /** Whether the answer is one of the labels in config.json, rather than free text. */
  labelled: boolean;
  /** The model's answer, from an output of the task's `shape`. */
  answerOf(output: unknown): string;
  matches(answer: string, expected: string): boolean;
}

export type TaskSpec =
  | { surface: "chat"; local: LocalContract; hubFilters?: readonly string[] }
  | {
      surface: "playground";
      local: LocalContract;
      playground: PlaygroundContract;
      check?: CheckContract;
      openLabel?: string;
      dtypePlan?: (dtype: Dtype) => DtypePlan;
    }
  | { surface: null };

const byScore = (items: { score: number }[]) =>
  items.every((item, i) => i === 0 || items[i - 1].score >= item.score);

const labelScores = array(object({ label: string(), score: number() }));

const ranked = rule(labelScores, "highest score first", byScore);

const detections = array(
  object({
    label: string(),
    score: number(),
    box: rule(
      object({ xmin: number(), ymin: number(), xmax: number(), ymax: number() }),
      "absolute pixels in the original image resolution, not normalized 0..1"
    ),
  })
);

const image = (data: TypedArrayName) =>
  rule(
    object({ data: typed(data), width: number(), height: number(), channels: number() }),
    "data.length is width * height * channels",
    (v: { data: { length: number }; width: number; height: number; channels: number }) =>
      v.data.length === v.width * v.height * v.channels
  );

const segments = array(
  object({
    // Both null for a mask-only model, which returns one unlabelled mask.
    label: nullable(string()),
    score: nullable(number()),
    mask: rule(
      object({ data: typed("Uint8ClampedArray"), width: number(), height: number() }),
      "one channel the size of the input; a value near 255 means the pixel is in this segment",
      (v: { data: Uint8ClampedArray; width: number; height: number }) =>
        v.data.length === v.width * v.height
    ),
  })
);

const oneItem = (shape: Shape) => rule(shape, "usually one item");

/**
 * Whisper was trained on subtitles, so silence and background noise come back as
 * caption tags ("[BLANK_AUDIO]", "(upbeat music)") rather than as nothing.
 * Speech doesn't produce brackets, so what's inside them is an artifact.
 */
function cleanTranscript(text: string): string {
  return text
    .replace(/[[(][^\])]*[\])]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[\s_-]+/g, " ").trim();

const topLabel: CheckContract = {
  labelled: true,
  answerOf: (output) => (output as { label: string }[])[0]?.label ?? "",
  // ImageNet's labels list synonyms ("tabby, tabby cat"), and any of them is right.
  matches: (answer, expected) => plain(expected) !== "" && [answer, ...answer.split(",")].some((name) => plain(name) === plain(expected)),
};

/** Models differ in how they write a sentence, not only in what they hear. */
const words = (text: string) => plain(text.replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}]+/gu, " "));

const sameWords: CheckContract = {
  labelled: false,
  answerOf: (output) => (output as { text: string }).text,
  matches: (answer, expected) => words(expected) !== "" && words(answer) === words(expected),
};

export const TASKS = {
  "audio-classification": {
    surface: "playground",
    local: { heads: ["ForAudioClassification", "Wav2Vec2ForSequenceClassification", "HubertForSequenceClassification", "WavLMForSequenceClassification"], needs: ["preprocessor"] },
    playground: {
      input: "audio",
      shape: ranked,
      hint: "Let the user drop or pick an audio file, then show the predicted labels as ranked horizontal bars with percentages.",
    },
  },
  "automatic-speech-recognition": {
    surface: "playground",
    local: { heads: ["ForCTC", "ForSpeechSeq2Seq", "WhisperForConditionalGeneration", "MoonshineForConditionalGeneration"], needs: ["tokenizer", "preprocessor"] },
    openLabel: "Transcribe",
    check: sameWords,
    // The encoder is the small graph and degrades badly quantized; the decoder
    // is the bulk of the weights and holds up at q4.
    dtypePlan: (dtype: Dtype) => ({ encoder_model: "fp32", decoder_model_merged: dtype }),
    playground: {
      input: "audio",
      shape: object({ text: string() }),
      hint: "Let the user drop or pick an audio file, show a running/loading state, then show the transcript with a copy button.",
      runDefaults: {
        // No `task` or `language`: an English-only Whisper refuses both, and
        // transformers.js transcribes with any other when neither is given.
        // Whisper sees 30 seconds at a time; the overlap keeps a word on a seam whole.
        chunk_length_s: 30,
        stride_length_s: 5,
      },
      adaptOutput: (raw: unknown) => {
        const output = raw as { text?: string } | { text?: string }[];
        const text = Array.isArray(output) ? output.map((chunk) => chunk.text).join(" ") : output.text;
        return { text: cleanTranscript(text ?? "") };
      },
    },
  },
  "background-removal": {
    surface: "playground",
    local: { heads: [], needs: ["preprocessor"] },
    playground: {
      input: "image",
      shape: rule(
        array(image("Uint8ClampedArray")),
        "exactly one image, the cutout: RGBA (channels 4), alpha marks the kept foreground",
        (v: unknown[]) => v.length === 1
      ),
      hint: "Draw the returned image onto a <canvas> the SAME width/height as its data — build `new ImageData(new Uint8ClampedArray(result[0].data), result[0].width, result[0].height)` and putImageData. Show it over a checkerboard background so transparency reads, and offer a Download (canvas.toDataURL('image/png')).",
      // The pipeline unwraps a single-image call to a bare RawImage, and Forge
      // always sends one image. Re-wrapping here also keeps playgrounds that
      // were already generated against the array working.
      adaptOutput: (raw: unknown) => (Array.isArray(raw) ? raw : [raw]),
    },
  },
  "depth-estimation": { surface: null },
  "document-question-answering": {
    surface: "playground",
    local: { heads: [], needs: ["tokenizer", "preprocessor"] },
    playground: {
      input: "image",
      inputHint:
        "The user drops or picks an IMAGE of a document AND types a QUESTION. Read the image as a data URL. Call `forge.run({ image: dataUrl, text: question })`.",
      shape: rule(
        array(object({ answer: nullable(string()) })),
        "exactly one item; answer is null when the model found none",
        (v: unknown[]) => v.length === 1
      ),
      hint: "Show the document image and a question field; display the answer as prominent text with a copy button, and say so plainly when there is no answer.",
    },
  },
  "feature-extraction": { surface: null },
  "fill-mask": {
    surface: "playground",
    local: { heads: ["ForMaskedLM"], needs: ["tokenizer"] },
    playground: {
      input: "text",
      shape: rule(
        array(object({ token_str: string(), score: number(), sequence: string() })),
        "best first",
        byScore
      ),
      hint: "A text input (instruct the user to include the model's mask token, e.g. [MASK]). Show the top predicted fillers as a ranked list with scores, and the full completed sentence for the top pick.",
    },
  },
  "image-classification": {
    surface: "playground",
    local: { heads: ["ForImageClassification"], needs: ["preprocessor"] },
    check: topLabel,
    playground: {
      input: "image",
      shape: ranked,
      hint: "Show the image, then the predictions as a ranked list of horizontal bars — bar width proportional to score, with the label and a percentage. Add a slider for how many top results to show.",
    },
  },
  "image-feature-extraction": { surface: null },
  "image-segmentation": {
    surface: "playground",
    local: { heads: ["ForSemanticSegmentation", "ForInstanceSegmentation", "ForUniversalSegmentation", "ForImageSegmentation", "DetrForSegmentation"], needs: ["preprocessor"] },
    playground: {
      input: "image",
      shape: segments,
      hint: "Show the image with each segment's mask overlaid as a translucent colored layer (one color per label), drawn onto a <canvas>. List the labels with a toggle to show/hide each. Paint a mask by drawing its data to a canvas and using the value as alpha.",
    },
  },
  // Vision-language models have no pipeline(): each needs its own model class,
  // so the worker's generic path can't drive one.
  "image-text-to-text": { surface: null },
  "image-to-image": {
    surface: "playground",
    local: { heads: ["ForImageSuperResolution"], needs: ["preprocessor"] },
    playground: {
      input: "image",
      shape: rule(image("Uint8Array"), "channels is 3 (RGB) or 4; expand RGB to RGBA before drawing"),
      hint: "Show the input and the output images side by side. Draw the output via ImageData onto a <canvas> at its own width/height, and offer a PNG download.",
    },
  },
  "image-to-text": {
    surface: "playground",
    local: { heads: ["VisionEncoderDecoderModel"], needs: ["tokenizer", "preprocessor"] },
    playground: {
      input: "image",
      shape: oneItem(array(object({ generated_text: string() }))),
      hint: "Show the image and, below it, the generated caption as prominent text with a copy button.",
    },
  },
  "object-detection": {
    surface: "playground",
    local: { heads: ["ForObjectDetection"], needs: ["preprocessor"] },
    playground: {
      input: "image",
      shape: detections,
      hint: "Draw each box over the displayed image with its label and score. Because the coords are in original-image pixels, position boxes as a PERCENTAGE of the image's natural size (e.g. left = box.xmin / naturalWidth * 100%), so they track the image at any display size. Add a score-threshold slider.",
      // transformers.js defaults the threshold to 0.9, which drops most of
      // DETR's real detections before the playground's own slider sees them.
      runDefaults: { threshold: 0.1 },
    },
  },
  "question-answering": {
    surface: "playground",
    local: { heads: ["ForQuestionAnswering"], needs: ["tokenizer"] },
    playground: {
      input: "text",
      inputHint:
        "The user fills TWO text fields: a QUESTION and a CONTEXT passage to answer from. Call `forge.run({ text: question, context: context })`.",
      shape: rule(object({ answer: string(), score: number() }), "no character offsets; find the answer's text in the context yourself"),
      hint: "A field for the question and a larger textarea for the context. Show the answer prominently with its confidence, and optionally highlight the answer within the context.",
    },
  },
  "summarization": {
    surface: "playground",
    local: { heads: [], needs: ["tokenizer"] },
    playground: {
      input: "text",
      shape: oneItem(array(object({ summary_text: string() }))),
      hint: "A large textarea for the source text, a Summarize button, then the summary shown as clean prose with a copy button.",
    },
  },
  "text-classification": {
    surface: "playground",
    local: { heads: ["ForSequenceClassification"], needs: ["tokenizer"] },
    check: topLabel,
    playground: {
      input: "text",
      shape: ranked,
      hint: "A textarea to enter text, then the predicted labels as ranked horizontal bars with percentages (e.g. sentiment). Run on submit.",
    },
  },
  // Base models also carry pipeline_tag=text-generation, but they can't hold a
  // conversation: the router rejects them, and locally they ramble.
  "text-generation": { surface: "chat", local: { heads: ["ForCausalLM", "LMHeadModel"], needs: ["tokenizer"] }, hubFilters: ["conversational"] },
  "text-to-audio": {
    surface: "playground",
    local: { heads: ["VitsModel", "ForTextToSpeech"], needs: ["tokenizer"] },
    playground: {
      input: "text",
      shape: rule(object({ audio: typed("Float32Array"), sampling_rate: number() }), "raw mono PCM samples in [-1, 1]"),
      hint: "A textarea and a Generate button. Encode the returned samples as a 16-bit PCM WAV Blob (write a 44-byte WAV header + Int16 samples at sampling_rate), make an object URL, and offer an <audio controls> player plus a download. Note: some voices may need a speaker embedding and can error — show the error clearly if so.",
    },
  },
  "text2text-generation": {
    surface: "playground",
    local: { heads: ["ForConditionalGeneration", "ForSeq2SeqLM"], needs: ["tokenizer"] },
    playground: {
      input: "text",
      shape: oneItem(array(object({ generated_text: string() }))),
      hint: "A textarea for the prompt/instruction and the generated output shown below with a copy button.",
    },
  },
  "token-classification": {
    surface: "playground",
    local: { heads: ["ForTokenClassification"], needs: ["tokenizer"] },
    playground: {
      input: "text",
      shape: rule(
        array(object({ entity: string(), score: number(), index: number(), word: string() })),
        "one entry per sub-word token that got a label other than O; `index` is the token's position and WordPiece continuations start with '##'; no character offsets, so find each word in the text yourself"
      ),
      hint: "A textarea, then render the input text with each detected span highlighted (a colored background per entity type) and the entity label shown on hover or inline. Include a legend of entity types.",
    },
  },
  "translation": {
    surface: "playground",
    local: { heads: ["MarianMTModel", "M2M100ForConditionalGeneration", "MBartForConditionalGeneration"], needs: ["tokenizer"] },
    playground: {
      input: "text",
      shape: oneItem(array(object({ translation_text: string() }))),
      hint: "A textarea for the source text and the translation shown below it with a copy button. (The model has a fixed language pair; don't add language pickers.)",
    },
  },
  "zero-shot-audio-classification": {
    surface: "playground",
    local: { heads: ["ClapModel"], needs: ["tokenizer", "preprocessor"] },
    playground: {
      input: "audio",
      inputHint:
        "The user drops or picks an AUDIO file and types a comma-separated list of candidate labels. Read the audio with `FileReader.readAsDataURL` and split the labels into an array. Call `forge.run({ audio: dataUrl, labels: [...] })`.",
      shape: rule(labelScores, "one entry per candidate label, in the order given, NOT sorted"),
      hint: "Audio input plus a candidate-labels input, then the labels sorted by score as ranked bars with percentages.",
    },
  },
  "zero-shot-classification": {
    surface: "playground",
    local: { heads: [], needs: ["tokenizer"] },
    playground: {
      input: "text",
      inputHint:
        "The user types TEXT in a textarea AND a comma-separated list of candidate labels. Split the labels into an array. Call `forge.run({ text, labels: ['label a', 'label b', ...] })`.",
      shape: rule(
        object({ sequence: string(), labels: array(string()), scores: array(number()) }),
        "labels and scores are aligned and sorted best first",
        (v: { labels: string[]; scores: number[] }) =>
          v.labels.length === v.scores.length && v.scores.every((x, i) => i === 0 || v.scores[i - 1] >= x)
      ),
      hint: "A textarea for the text and an input for candidate labels. Show each label with its score as a ranked horizontal bar.",
    },
  },
  "zero-shot-image-classification": {
    surface: "playground",
    local: { heads: ["CLIPModel", "SiglipModel"], needs: ["tokenizer", "preprocessor"] },
    playground: {
      input: "image",
      inputHint:
        "The user drops or picks an IMAGE and types a comma-separated list of candidate labels. Read the image with `FileReader.readAsDataURL` and split the labels into an array. Call `forge.run({ image: dataUrl, labels: [...] })`.",
      shape: ranked,
      hint: "Image input plus a candidate-labels input. Show the image, then the labels as ranked bars with percentages.",
    },
  },
  "zero-shot-object-detection": {
    surface: "playground",
    local: { heads: ["OwlViTForObjectDetection", "Owlv2ForObjectDetection", "GroundingDinoForObjectDetection"], needs: ["tokenizer", "preprocessor"] },
    playground: {
      input: "image",
      inputHint:
        "The user drops or picks an IMAGE and types a comma-separated list of candidate object labels. Read the image as a data URL and split the labels. Call `forge.run({ image: dataUrl, labels: [...] })`.",
      shape: detections,
      hint: "Draw each detected box over the displayed image (position boxes as a PERCENTAGE of the image's natural size), with its label and score. Add a candidate-labels input and a score-threshold slider.",
      runDefaults: { threshold: 0.1 },
    },
  },
} as const satisfies Record<string, TaskSpec>;

export type HfTask = keyof typeof TASKS;

export const hfTasks = Object.keys(TASKS) as HfTask[];

export function taskSpec(task: HfTask): TaskSpec {
  return TASKS[task];
}

export function playgroundContract(task: HfTask): PlaygroundContract {
  const spec = taskSpec(task);
  if (spec.surface !== "playground") throw new Error(`${task} has no playground.`);
  return spec.playground;
}

/** Null for a task whose answers have no single right one. */
export function checkContract(task: HfTask): CheckContract | null {
  const spec = taskSpec(task);
  return (spec.surface === "playground" && spec.check) || null;
}

export function dtypePlan(task: HfTask, dtype: Dtype): DtypePlan {
  const spec = taskSpec(task);
  return (spec.surface === "playground" && spec.dtypePlan?.(dtype)) || dtype;
}

/** The button that opens a model, named for where openModel() lands. */
export function openLabel(task: HfTask): string {
  const spec = taskSpec(task);
  if (spec.surface === "chat") return "Use in chat";
  return (spec.surface === "playground" && spec.openLabel) || "Use in playground";
}

/** Whether Forge can run this model, and if not, why (for the disabled button's tooltip). */
export function canRun(model: Pick<Model, "task" | "runtime">): { ok: true } | { ok: false; reason: string } {
  const { surface } = taskSpec(model.task);
  if (surface === null) return { ok: false, reason: "This task isn't supported yet" };
  // A playground runs through the browser worker. Chat has its own server path.
  if (surface === "playground" && model.runtime !== "browser") {
    return { ok: false, reason: "This task only runs on browser (WebGPU) models" };
  }
  return { ok: true };
}

/** "automatic-speech-recognition" → "Automatic Speech Recognition". Takes a string: share links carry unchecked task names. */
export function taskLabel(task: string): string {
  return task
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
