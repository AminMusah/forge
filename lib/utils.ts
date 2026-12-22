import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// tailwind-merge can't read app/globals.css. A token it doesn't know never
// conflicts with anything, so cn("py-page-y", "py-4") would keep both classes.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      spacing: [
        "stack-2xs",
        "stack-xs",
        "stack-sm",
        "stack-md",
        "stack-lg",
        "stack-xl",
        "page-y",
        "empty-y",
      ],
      radius: ["control"],
      text: ["composer", "2xs"],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
