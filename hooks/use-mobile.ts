import { useMediaQuery } from "@/lib/client-env";

/** Under Tailwind's `md`. The vendored sidebar imports this name from here. */
export function useIsMobile() {
  return useMediaQuery("(max-width: 767px)");
}
