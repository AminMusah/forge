// Loaded into the server under test with --import, before Next wraps fetch.
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.host !== "huggingface.co") return real(input, init);
  return real(new URL(url.pathname + url.search, process.env.FORGE_VERIFY_HUB), init ?? input);
};
