const FILENAME_PART = /\.onnx|_quantized|_q4|_fp16/;
const IDENTIFIERS = new Set(["DTYPE_SUFFIX", "weightFiles"]);

const message =
  "Don't work out a model's ONNX files from filenames. Which files a model loads depends on its architecture's sessions (encoder/decoder), the dtype suffix and external-data chunks (.onnx_data), and only transformers.js knows those. Guessing hid most of the Hub (5115eaa), listed models that couldn't load (cb1383c), kept a second copy of the rules in search (c31027a), and sized a 2.7 GB model as \"0MB\". Build a spec with loadSpecFor(model) and ask @/lib/browser-models: probeHubModel, downloadState, removeDownload, listDownloads.";

export const noOnnxFilename = {
  meta: { type: "problem", messages: { filename: message }, schema: [] },
  create(context) {
    const report = (node) => context.report({ node, messageId: "filename" });
    return {
      Literal(node) {
        if (typeof node.value === "string" && FILENAME_PART.test(node.value)) report(node);
        // A regex spells the dot as \., so test the pattern with escapes dropped.
        else if (node.regex && FILENAME_PART.test(node.regex.pattern.replace(/\\/g, ""))) report(node);
      },
      TemplateElement(node) {
        if (FILENAME_PART.test(node.value.cooked ?? node.value.raw)) report(node);
      },
      Identifier(node) {
        if (IDENTIFIERS.has(node.name)) report(node);
      },
    };
  },
};
