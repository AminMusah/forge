<h1 align="center">Forge</h1>
<p align="center"><b>Test open models without the setup.</b></p>
<p align="center">
  <a href="https://modelplayground.dev">Try it</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#how-its-built">How it's built</a>
</p>

---

Forge runs Hugging Face models on your GPU, in the browser. No install, no account. Local models
need no API key at all.

<p align="center">
  <img src="docs/demo.gif" width="820" alt="Forge generating an object detection playground, then running a model on an image in the browser" />
</p>

1. Search Hugging Face from inside Forge and pick a model.
2. The weights download to your browser and compile on your GPU.
3. Test it in a playground generated for that model's task. Text models open in chat instead.

The images and audio you test with never leave your browser. A capable chat model is usually too
large for one, so those can also run through the Hugging Face router on your own token.

## Quickstart

```bash
pnpm install && pnpm dev
```

Needs Node 22.13+ and pnpm 11. Local models need WebGPU: Chrome or Edge 113+, Firefox, or Safari 26.

## Features

- 22 task types: transcription, classification, object detection, segmentation, translation,
  summarization, and more.
- A generated UI for every task except chat, compiled in-browser and sandboxed. You can read the
  source.
- Cold-load time, tokens/sec, and per-run latency, measured on your hardware.
- Whichever of q4, q4f16, fp16 and int8 a model ships.
- Any OpenAI-compatible endpoint for chat or codegen, including your own Ollama.

## Keys

Three optional connections, each stored in an httpOnly cookie:

| Connection         | Used for                          |
| ------------------ | --------------------------------- |
| Hugging Face token | Cloud chat through the HF router  |
| Chat provider      | Any OpenAI-compatible endpoint    |
| Codegen provider   | The model that writes playgrounds |

No accounts, and nothing you type is collected. The hosted site counts page views with
Vercel Web Analytics, which is cookieless. A local Ollama works only when you run Forge on your own
machine with `pnpm dev`.

## Benchmark records

Forge can share how models run, so that a benchmark can compare them on different GPUs. This needs a
server with a store for the records. A copy you run yourself has none and sends no records, unless
you set `NEXT_PUBLIC_CONVEX_URL` and `BENCHMARK_WRITE_SECRET`.

On a server with a store, sharing is on until you turn it off. Nothing is sent before a notice about
it has been on your screen. From then on, each time a model finishes, fails or is stopped in your
browser, the browser sends one record:

- The model's public Hugging Face id, its task, its quantization and the transformers.js version.
- Whether it worked, failed or was stopped. For a failure, also its kind, from a fixed list, and
  whether the model was loading or running.
- How long the model took to load, whether it was downloaded, cached or already loaded, how long it
  took to run, its speed, whether that was its first run, and how many tokens it read and wrote.
- Whether it ran on the GPU or the CPU, the GPU's vendor and architecture, the browser engine and the
  operating system family.
- Whether it was ordinary use or a benchmark you started.

A tab sends at most six records of ordinary use a minute and drops the rest, so a playground on a live
camera doesn't send one per frame.

**Benchmark on my device**, in the model menu, runs a model on fixed input: one warm-up, then three
replies of 128 tokens for a chat model or five runs for a playground model. It sends one record with
the medians, or one failure if the model fails, and nothing if you cancel it. Each browser shares at
most one result and one failure per model in 24 hours, so that one person can't fill a ranking. It
remembers that in its local storage and doesn't send it. With sharing off, or after that one, it
still shows you the result. The **Benchmark** page also shows your last speed for each model, which it keeps
in the browser's local storage and doesn't send.

A record never holds your prompts, the model's output, your files, the text of an error or any
identifier, and a model that isn't public is never recorded. The server asks Hugging Face whether
the model is public and names only the model. The store keeps the time each record arrived. As with
any request, the server's host sees the IP address it came from. Forge doesn't store that address or
pass it on.

The **Benchmark** page compares the models of one task on one GPU group, starting with yours. Only
benchmarks people start are ranked, and only with at least two of them for a model. A
single one shows its speed without a rank. Models whose
speeds are within 25% of each other share a range of places, because repeats on one laptop differ by
up to that much. The page reads the results straight from the store, so opening it connects your
browser to Convex, and it asks Hugging Face for the download size of the models on screen. Without
`NEXT_PUBLIC_CONVEX_URL` the page says there is nothing to compare, and the sidebar leaves it out.

To turn sharing off, choose **Don't share** in the notice, or switch off **Share benchmark results**
under Providers. It takes effect at once, in every open tab, for models that are already running too.
A browser that sends Global Privacy Control counts as turned off. Your choice is kept in the
browser's local storage, and a browser that can't keep it sends nothing.

## Deploying

Every variable in `.env.example` is optional and off by default. `/api/codegen` has no
authentication, so rate-limit it at your edge before turning on free codegen publicly.
`/api/runs` has none either: rate-limit it too if you set up a store for benchmark records.

## How it's built

- `lib/browser-models/` is the only code that touches transformers.js. A `LoadSpec` from
  `loadSpecFor(model)` goes both to `pipeline()` in the one warm worker and to `ModelRegistry` for
  search, download sizes and cache removal, so they agree on which files a model needs.
- Local inference implements the AI SDK's `ChatTransport` (`lib/browser-transport.ts`), so nothing
  downstream knows where tokens came from.
- Playgrounds are generated TSX, compiled with esbuild-wasm and run in a sandboxed iframe
  (`lib/playground/`).
- State is zustand stores in `hooks/`. Chats and the model catalog persist to localStorage.

## Feedback

Found a bug or have a request? [Open an issue](https://github.com/AminMusah/forge/issues).

## License

[MIT](LICENSE)
