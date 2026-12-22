/** The GPU WebGPU would run on, as the browser reports it. Either field may be empty. */
export interface GpuAdapter {
  vendor: string;
  architecture: string;
}

interface WebGPU {
  requestAdapter(): Promise<{ info?: Partial<GpuAdapter> } | null>;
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
    const found = await gpu?.requestAdapter().catch(() => null);
    return found ? { vendor: found.info?.vendor ?? "", architecture: found.info?.architecture ?? "" } : null;
  })();
  return adapter;
}

export async function hasWebGPU(): Promise<boolean> {
  return (await webgpuAdapter()) !== null;
}
