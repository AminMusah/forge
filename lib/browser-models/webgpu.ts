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

/** Whether this browser has WebGPU at all, even when it gives no adapter. */
export const knowsWebGPU = () => typeof navigator !== "undefined" && Boolean((navigator as { gpu?: WebGPU }).gpu);

interface Device {
  lost: Promise<{ reason: string }>;
}

/**
 * Watches every device asked for from now on in this thread, and tells whether
 * one went away without being destroyed on purpose. ONNX Runtime keeps its device
 * to itself, and after a loss it can fail with an error of its own that never
 * mentions the GPU.
 */
export function watchForLostDevice(): () => boolean {
  let lost = false;
  const adapters = (globalThis as { GPUAdapter?: { prototype: { requestDevice(...args: unknown[]): Promise<Device> } } }).GPUAdapter?.prototype;
  if (!adapters) return () => lost;
  const requestDevice = adapters.requestDevice;
  adapters.requestDevice = async function (...args) {
    const device = await requestDevice.apply(this, args);
    void device.lost.then(({ reason }) => {
      if (reason !== "destroyed") lost = true;
    });
    return device;
  };
  return () => lost;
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
