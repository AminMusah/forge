import { FORGE_SDK_SOURCE } from "@/lib/playground/bridge";

/**
 * Wraps a compiled playground module into the sandboxed-iframe document it runs
 * in. The shell every generated playground shares: an import map that resolves
 * the substrate, the injected `forge` SDK, and the compiled code as a module.
 *
 * Deliberately not React-specific in what it hosts — only the generated code is.
 */

const REACT = "https://esm.sh/react@19.2.4";
const REACT_DOM = "https://esm.sh/react-dom@19.2.4";
const SCHEDULER = "https://esm.sh/scheduler@0.27.0";

/** Bare specifiers → pinned esm.sh. `external` keeps ONE react instance
 *  (react-dom importing its own copy causes "invalid hook call"), and one exact
 *  scheduler, whose address the policy below can name. */
const IMPORT_MAP = JSON.stringify({
  imports: {
    react: REACT,
    "react/jsx-runtime": `${REACT}/jsx-runtime`,
    "react-dom": `${REACT_DOM}?external=react,scheduler`,
    "react-dom/client": `${REACT_DOM}/client?external=react,scheduler`,
    scheduler: SCHEDULER,
  },
});

/** WebRTC is the one connection no policy covers. First in the module, so it is gone before the playground's code runs. */
const NO_WEBRTC = `for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) Object.defineProperty(window, name, { value: undefined });`;

/**
 * A playground may have been written by a stranger, and is given the user's
 * pictures and recordings, so nothing may leave its frame but forge.run() calls.
 * The scripts are named by their hash: "unsafe-inline" would let the playground
 * open a frame of its own whose scripts still have WebRTC. A frame can also send
 * itself to another site, which only its parent can refuse: see frame-src in
 * next.config.ts.
 */
async function policy(scripts: readonly string[]): Promise<string> {
  const hashes = await Promise.all(scripts.map(hashSource));
  // A path matches exactly, or everything under it when it ends in a slash.
  const libraries = [REACT, REACT_DOM, SCHEDULER].flatMap((url) => [url, `${url}/`]);
  return [
    "default-src 'none'",
    `script-src ${[...hashes, ...libraries].join(" ")}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "connect-src data: blob:",
  ].join("; ");
}

async function hashSource(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
}

/**
 * The HTML parser ends script data at the first `</script`, wherever it occurs —
 * including inside a JS string literal, which esbuild preserves verbatim. A
 * generated playground that so much as mentions the closing tag in a label would
 * terminate its own module early and render blank, and compilation SUCCEEDS, so
 * the auto-fix loop never sees an error to fix.
 *
 * `<\/script` is the same string to JavaScript and invisible to the HTML parser.
 * Scoped to `</script` on purpose: escaping every `</` would corrupt regex
 * literals like /a</ .
 */
const escapeScriptClose = (js: string) => js.replace(/<\/script/gi, "<\\/script");

export async function buildPlaygroundSrcdoc(compiledJs: string): Promise<string> {
  // The parser turns \r\n into \n before the browser hashes a script.
  const playground = escapeScriptClose(`${NO_WEBRTC}\n${compiledJs}`).replace(/\r\n?/g, "\n");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${await policy([IMPORT_MAP, FORGE_SDK_SOURCE, playground])}" />
<script type="importmap">${IMPORT_MAP}</script>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0b0c; color: #e7e7e9; padding: 16px; font: 14px system-ui, sans-serif; }
</style>
</head>
<body>
<div id="root"></div>
<script>${FORGE_SDK_SOURCE}</script>
<script type="module">${playground}</script>
</body>
</html>`;
}
