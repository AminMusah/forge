import { noOnnxFilename } from "./no-onnx-filename.mjs";
import { restricted } from "./restricted.mjs";

const modelCall = "/^(streamText|generateText|streamObject|generateObject)$/";

const isTask = (side) => `:matches([${side}.name="task"], [${side}.property.name="task"])`;
const isString = (side) => `[${side}.type="Literal"][${side}.value=/./]`;

const forge = {
  meta: { name: "forge" },
  rules: {
    "no-onnx-filename": noOnnxFilename,
    "forward-abort-signal": restricted({
      selector:
        `CallExpression:matches([callee.name=${modelCall}], [callee.property.name=${modelCall}])` +
        // Nested :has, because esquery drops the second `>` in `:has(> A > B)`.
        `:not(:has(> ObjectExpression:has(> Property[key.name="abortSignal"])))`,
      message:
        "This model call has no abortSignal, so when the user presses Stop or leaves the page the generation keeps running upstream and is billed to their key (ccf27ea). Pass abortSignal in this options object: req.signal in a route handler, or the signal of the run that owns the call in the browser.",
    }),
    "no-task-name-branch": restricted({
      selector:
        `BinaryExpression[operator=/^[!=]==$/]:matches(${isTask("left")}${isString("right")}, ${isTask("right")}${isString("left")}), ` +
        `SwitchStatement:matches([discriminant.name="task"], [discriminant.property.name="task"]) > SwitchCase[test.type="Literal"]`,
      message:
        "Comparing a task to a task name puts per-task behaviour where the task's other readers (worker, download size, codegen prompt, UI labels) can't see it. That is how worker output drifted from what the playground prompt promised (12d5aab: background-removal returned a bare image; 639640c: detection's 0.9 threshold hid every box). Read or add a TaskSpec field in lib/tasks.ts instead: taskSpec(task).surface, openLabel, canRun, dtypePlan, hubFilters, playground.runDefaults or playground.adaptOutput.",
    }),
    "persist-through-schema": restricted({
      selector:
        'ImportDeclaration[source.value="zustand/middleware"][importKind!="type"] > ImportSpecifier[imported.name="persist"][importKind!="type"]',
      message:
        "Persist a store through persisted() from \"@/lib/persisted\", not zustand's persist. It requires a version, a typed partialize, a migrate for older versions and a parse for the stored JSON, and storage can only overwrite the fields partialize names. Persist only what code can't know (user choices, ids, learned facts), never a copy of data code owns: the model store persisted whole Model objects and let them win over lib/models.ts, so a returning user kept stale curated models and a broken Hub pick forever (9d57107).",
    }),
  },
};

export default forge;
