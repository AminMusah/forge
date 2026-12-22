import { noOnnxFilename } from "./no-onnx-filename.mjs";
import { restricted } from "./restricted.mjs";
import { rhythmTokens } from "./rhythm-tokens.mjs";
import { stableStoreSelector } from "./stable-store-selector.mjs";

const modelCall = "/^(streamText|generateText|streamObject|generateObject)$/";

const isTask = (side) => `:matches([${side}.name="task"], [${side}.property.name="task"])`;
const isString = (side) => `[${side}.type="Literal"][${side}.value=/./]`;
const isErrorText = (path) =>
  `:matches([${path}.property.name="message"], [${path}.name=/^(message|msg|errorMessage|detail)$/], [${path}.callee.name="String"])`;

const envName = "/^(NODE_ENV|VERCEL|VERCEL_ENV)$/";
// A page origin that is judged: passed to a function, compared, or matched on.
// Building a link from it (origin + path) decides nothing.
const isPageOrigin = `MemberExpression:matches([object.name="location"], [object.property.name="location"])[property.name=/^(origin|host|hostname)$/]`;

const browserGlobal = "/^(window|navigator|document)$/";
const pageRead = "/^(innerWidth|matchMedia|location|navigator)$/";
// useClientSnapshot is how a component reads one of these, so its reader may.
const inSnapshot = '[callee.name="useClientSnapshot"] *';

const forge = {
  meta: { name: "forge" },
  rules: {
    "no-onnx-filename": noOnnxFilename,
    "rhythm-tokens": rhythmTokens,
    "stable-store-selector": stableStoreSelector,
    "forward-abort-signal": restricted({
      selector:
        `CallExpression:matches([callee.name=${modelCall}], [callee.property.name=${modelCall}])` +
        // Nested :has, because esquery drops the second `>` in `:has(> A > B)`.
        `:not(:has(> ObjectExpression:has(> Property[key.name="abortSignal"])))`,
      message:
        "This model call has no abortSignal, so when the user presses Stop or leaves the page the generation keeps running upstream and is billed to their key (ccf27ea). Pass abortSignal in this options object: in a route, the signal that serve() or serveStream() from lib/api/server.ts hands the handler; in the browser, the signal of the run that owns the call.",
    }),
    "api-via-contract": restricted({
      selector: [
        'CallExpression[callee.name="fetch"]:matches([arguments.0.value=/^\\/api\\//], [arguments.0.quasis.0.value.raw=/^\\/api\\//])',
        'CallExpression[callee.property.name="catch"][callee.object.callee.property.name="json"]',
        'TSAsExpression TSTypeLiteral > TSPropertySignature[key.name="error"]',
        "ExportNamedDeclaration > FunctionDeclaration[id.name=/^(GET|POST|PUT|PATCH|DELETE)$/]",
      ].join(", "),
      message:
        "Calls to Forge's own API go through lib/api. Add or reuse the contract in lib/api/routes.ts, build the handler with serve() or serveStream() from lib/api/server.ts, and call it with callApi() or api.* from lib/api/client.ts. Hand-parsing a response can't tell our failure from an edge rejection: an edge's {error:{message}} reached the user as \"[object Object]\" and the 402 wall was lost with the status (c783e0e), and an edge's HTML 403 became a JSON parse error (38f7b9e). A hand-copied request type drifts from the route's zod schema. Our failures carry {forge: 1, code, detail} (ForgeError.toWire), and lib/api reads anything else as edge-rejected.",
    }),
    "no-error-text-matching": restricted({
      selector: [
        `CallExpression[callee.property.name=/^(test|exec)$/][callee.object.regex]${isErrorText("arguments.0")}`,
        `CallExpression[callee.property.name=/^(match|matchAll|includes|startsWith|endsWith|search)$/]${isErrorText("callee.object")}`,
      ].join(", "),
      message:
        "Don't match an error's text here. A library rewords a message and the match silently stops working, and a broad pattern mislabels what it catches: the worker's regexes read a WASM trap as a bad export, so every model after a trapping one looked broken (e016e15). Branch on ForgeError.code. When a library only reports text, add the pattern to classify(error, origin)'s table in lib/forge-error.ts (origins: ort, local-endpoint) with a FailureCode for it.",
    }),
    "no-raw-abort-controller": restricted({
      selector: 'NewExpression:matches([callee.name="AbortController"], [callee.property.name="AbortController"])',
      message:
        "A hand-made AbortController has no owner: nothing aborts it when a newer run starts or the component unmounts. That is how codegen kept billing after the user left the page (d0ef1bd), how StrictMode's second mount never restarted an aborted generation (99913be), and how a superseded run wrote \"Stopped\" over the live one (397440b). In a component or hook, use useLatestRun(run, handlers) from \"@/lib/lifetime\": it aborts the previous run and on unmount, and only the current run's result reaches your handlers. In a route, use the signal serve() or serveStream() from lib/api/server.ts passes you. For work that must outlive the page, pass DETACHED from \"@/lib/lifetime\".",
    }),
    "browser-globals-via-client-env": restricted({
      selector: [
        `UnaryExpression[operator="typeof"][argument.name=${browserGlobal}]`,
        'BinaryExpression[operator="in"][left.value="gpu"]',
        `MemberExpression[object.name="window"][property.name=${pageRead}]:not(${inSnapshot})`,
        `CallExpression[callee.name="matchMedia"]:not(${inSnapshot})`,
        'ImportSpecifier[imported.name=/^(hasWebGPU|webgpuAdapter)$/]',
      ].join(", "),
      message:
        "Only the browser has this value. Read during render, it breaks hydration; copied into state from an effect, it shows the wrong thing first and is the mount flag react-hooks/set-state-in-effect rejects. Each hand-made reader differed, and some asked for navigator.gpu instead of an adapter, so a blocklisted GPU was offered models it couldn't run (5283c4d, f86be5b). Use a hook from \"@/lib/client-env\": useHasWebGPU(), useWebGPUAdapter(), useMounted(), useMediaQuery(query), or useClientSnapshot(read, server, subscribe) for something new. For a value only an event handler needs, read it in the lib function that does the work, as buildShareLink() in lib/playground/share.ts does.",
    }),
    "no-env-branching": restricted({
      selector: [
        `MemberExpression[object.property.name="env"]:matches([property.name=${envName}], [property.value=${envName}])`,
        `VariableDeclarator[init.property.name="env"] > ObjectPattern > Property[key.name=${envName}]`,
        'CallExpression[callee.name="isHostedDeploy"]',
        `CallExpression > ${isPageOrigin}.arguments`,
        `BinaryExpression[operator=/^[!=]==?$/] > ${isPageOrigin}`,
        `MemberExpression > ${isPageOrigin}.object`,
      ].join(", "),
      message:
        "Don't work out \"hosted or local\" here. The answer decides which addresses the server fetches, cookie Secure, free-codegen metering and whether Ollama is offered, and every copy of the test drifted: metering ignored it (aa43822), and the page asked its origin while the server asked NODE_ENV, so Forge offered an Ollama its server refused to save (27465e9). Ask the policy: policy.* from \"@/lib/deployment/server\" on the server, useLocalEndpoints() from \"@/lib/deployment/client\" in the browser. If it lacks your question, add a verb there.",
    }),
    "endpoint-via-policy": restricted({
      selector: [
        'ImportDeclaration[source.value="@ai-sdk/openai-compatible"]',
        'ImportExpression[source.value="@ai-sdk/openai-compatible"]',
      ].join(", "),
      message:
        "Reach a user's endpoint through lib/deployment. A model built with createOpenAICompatible directly skips the address guard and the redirect refusal, which is how chat and codegen kept calling unchecked addresses after the save route was guarded (9bb56d0). On the server, use policy.endpointModel(connection, name), policy.fetchEndpoint and policy.assertReachable from \"@/lib/deployment/server\". In the browser, use localModel(baseURL, modelId) from \"@/lib/deployment/client\".",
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
