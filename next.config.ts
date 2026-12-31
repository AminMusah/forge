import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A playground's frame may not send itself to another site: whatever the user
  // gave it could go along in the address. The rest of its policy is in
  // lib/playground/iframe.ts.
  headers: async () => [
    { source: "/:path*", headers: [{ key: "Content-Security-Policy", value: "frame-src 'self'" }] },
  ],
  // transformers.js ships Node-only bindings it never needs in the browser.
  // Alias them away so they can't be pulled into the client bundle.
  turbopack: {
    resolveAlias: {
      "onnxruntime-node": { browser: "./lib/empty-module.ts" },
      sharp: { browser: "./lib/empty-module.ts" },
      // Its browser build is behind a package.json field Turbopack doesn't read.
      "@huggingface/hub": { browser: "./node_modules/@huggingface/hub/dist/browser/index.mjs" },
    },
  },
};

export default nextConfig;
