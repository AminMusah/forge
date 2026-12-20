import next from "eslint-config-next/core-web-vitals";

import forge from "./eslint-rules/index.mjs";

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
     * react-hooks v7 (bundled by eslint-config-next 16) ships a batch of new
     * rules as errors that fire on pre-existing, often-deliberate patterns —
     * mount-guard setState and the like. They stay WARNINGS until the change
     * that removes each one's hits promotes it. exhaustive-deps is left at its
     * default warn — it already correctly flags the deliberate `transport` memo
     * dep in use-conversation.ts.
     */
    rules: {
      "react-hooks/set-state-in-effect": "warn",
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
];
