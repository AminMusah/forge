import { useClientSnapshot } from "@/lib/client-env";

const onResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

export function useViewportWidth(): number {
  return useClientSnapshot(() => window.innerWidth, 0, onResize);
}
