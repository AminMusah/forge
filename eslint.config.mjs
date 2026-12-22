import next from "eslint-config-next/core-web-vitals";

import forge from "./eslint-rules/index.mjs";

const BROWSER_MODELS_ONLY =
  'Import from "@/lib/browser-models" only. It is the one module that configures transformers.js (env.allowLocalModels=false, so it never probes Forge\'s own /models route) and turns a model into a LoadSpec that the worker and the cache both read. A second importer brings back a second set of filename rules: search, sizing and the worker disagreed about which files a model needs (5115eaa, cb1383c, c31027a).';

/**
 * Flat config. The rule that earns this file is react-hooks/exhaustive-deps:
 * tsc says nothing about hook dependencies, and this codebase coordinates a lot
 * of interlocking effects and refs (see components/chat/playground-view.tsx and
 * app/models/downloaded/page.tsx), where a stale closure is invisible to CI.
 */
export default [
  {
    // Vendored shadcn/base-ui primitives — not ours to lint or hand-edit.
    ignores: [
      "components/ui/**",
      ".next/**",
      "public/vendor/**",
      ".verify/**",
      "node_modules/**",
      "next-env.d.ts",
      "convex/_generated/**",
      // Verbatim past mistakes, linted only by eslint-rules/proofs.test.mjs.
      "eslint-rules/proofs/**",
    ],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    plugins: { forge },
  },
  ...next,
  {
    /**
     * eslint-config-next's own severities can change with an upgrade, so the
     * react-hooks rules this codebase relies on are set here.
     */
    rules: {
      "react-hooks/exhaustive-deps": "error",
      "react-hooks/set-state-in-effect": "error",
      "react-hooks/static-components": "error",
      "react-hooks/use-memo": "warn",
      "react-hooks/rules-of-hooks": "error",
    },
  },
  // One block per forge rule, so its file exemptions sit next to it.
  {
    rules: { "forge/forward-abort-signal": "error" },
  },
  {
    // Verify checks pick a curated model and its fixture by task on purpose.
    ignores: ["scripts/verify/**"],
    rules: { "forge/no-task-name-branch": "error" },
  },
  {
    // lib/browser-models owns the filename rules by asking transformers.js. The
    // lint plugin spells the patterns it looks for, and verify checks describe
    // the files transformers.js reports.
    ignores: ["lib/browser-models/**", "eslint-rules/**", "scripts/verify/**"],
    rules: { "forge/no-onnx-filename": "error" },
  },
  {
    // lib/api is the HTTP boundary. Verify checks call routes raw on purpose:
    // they test the wire itself. The share card answers an image to a
    // crawler, not JSON to Forge's client.
    ignores: ["lib/api/**", "scripts/verify/**", "app/p/card/route.tsx"],
    rules: { "forge/api-via-contract": "error" },
  },
  {
    // classify() is the one place error text is read.
    ignores: ["lib/forge-error.ts", "eslint-rules/**"],
    rules: { "forge/no-error-text-matching": "error" },
  },
  {
    // lib/lifetime.ts owns every run. Verify's tests drive signals by hand.
    ignores: ["lib/lifetime.ts", "scripts/verify/**"],
    rules: { "forge/no-raw-abort-controller": "error" },
  },
  {
    // lib/deployment owns the answer.
    ignores: ["lib/deployment/**"],
    rules: { "forge/no-env-branching": "error", "forge/endpoint-via-policy": "error" },
  },
  {
    // UI code only: lib is where the browser gets read. The vendored
    // components/ui is ignored above.
    files: ["app/**", "components/**", "hooks/**"],
    rules: { "forge/browser-globals-via-client-env": "error" },
  },
  {
    // The one place zustand's persist is wrapped.
    ignores: ["lib/persisted.ts"],
    rules: { "forge/persist-through-schema": "error" },
  },
  {
    rules: { "forge/stable-store-selector": "error" },
  },
  {
    // Where Forge's own classes are written. lib holds the prompt and page of
    // generated playgrounds, which don't have Forge's tokens. A dialog that
    // doesn't fit the screen is no spacing fault: dialogs.content-reachable
    // covers those.
    files: ["app/**", "components/**", "hooks/**"],
    rules: { "forge/rhythm-tokens": "error" },
  },
  {
    // Verify's catalog checks read the Hub through transformers.js in Node as an
    // oracle the app's own code can't bend.
    ignores: ["lib/browser-models/**", "scripts/verify/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "@huggingface/transformers", message: BROWSER_MODELS_ONLY }],
          // The run record is also parsed on the server, where the index can't be imported.
          patterns: [{ group: ["@/lib/browser-models/*", "!@/lib/browser-models/run-record"], message: BROWSER_MODELS_ONLY }],
        },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "ImportExpression[source.value='@huggingface/transformers']", message: BROWSER_MODELS_ONLY },
      ],
    },
  },
];
