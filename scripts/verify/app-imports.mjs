import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let root;
let rootURL;

export function initialize(data) {
  root = data.root;
  rootURL = pathToFileURL(root).href;
}

export async function resolve(specifier, context, nextResolve) {
  const base = specifier.startsWith("@/")
    ? path.join(root, specifier.slice(2))
    : // The app imports its own TypeScript without extensions, as the bundler allows.
      /^\.\.?\//.test(specifier) && context.parentURL?.startsWith(rootURL) && !path.extname(specifier)
      ? path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
      : null;
  if (base) {
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base]) {
      try {
        return await typescriptFormat(await nextResolve(pathToFileURL(candidate).href, context));
      } catch {}
    }
  }
  return typescriptFormat(await nextResolve(specifier, context));
}

// Without a format, Node parses an app .ts file as CommonJS first and warns when that fails.
function typescriptFormat(result) {
  return result.url.startsWith(rootURL) && result.url.endsWith(".ts") ? { ...result, format: "module-typescript" } : result;
}
