import { restricted } from "./restricted.mjs";

const modelCall = "/^(streamText|generateText|streamObject|generateObject)$/";

const forge = {
  meta: { name: "forge" },
  rules: {
    "forward-abort-signal": restricted({
      selector:
        `CallExpression:matches([callee.name=${modelCall}], [callee.property.name=${modelCall}])` +
        // Nested :has, because esquery drops the second `>` in `:has(> A > B)`.
        `:not(:has(> ObjectExpression:has(> Property[key.name="abortSignal"])))`,
      message:
        "This model call has no abortSignal, so when the user presses Stop or leaves the page the generation keeps running upstream and is billed to their key (ccf27ea). Pass abortSignal in this options object: req.signal in a route handler, or the signal of the run that owns the call in the browser.",
    }),
  },
};

export default forge;
