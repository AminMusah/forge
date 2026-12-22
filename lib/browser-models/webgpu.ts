/**
 * The GPU a model runs on, as the browser reports it. Either field may be empty.
 * The browser's `device` and `description` strings can identify a machine, so
 * they stop here.
 */
export interface GpuAdapter {
  vendor: string;
  architecture: string;
}

interface WebGPU {
  requestAdapter(options: { powerPreference: "high-performance" }): Promise<{ info?: Partial<GpuAdapter> } | null>;
}

let adapter: Promise<GpuAdapter | null> | null = null;

/**
 * The adapter WebGPU would use, or null when there is none. `navigator.gpu`
 * existing is not enough: a blocklisted or headless GPU has the object and
 * returns no adapter, and a model then fails only after its download.
 */
export function webgpuAdapter(): Promise<GpuAdapter | null> {
  adapter ??= (async () => {
    const gpu = typeof navigator === "undefined" ? undefined : (navigator as { gpu?: WebGPU }).gpu;
    // The preference transformers.js gives ONNX Runtime: with two GPUs, asking
    // without it can name the one the model doesn't run on.
    const found = await gpu?.requestAdapter({ powerPreference: "high-performance" }).catch(() => null);
    return found ? { vendor: found.info?.vendor ?? "", architecture: found.info?.architecture ?? "" } : null;
  })();
  return adapter;
}

export async function hasWebGPU(): Promise<boolean> {
  return (await webgpuAdapter()) !== null;
}
