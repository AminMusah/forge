import { create } from "zustand";

/**
 * Open/close state for the command palette. Dedicated rather than folded into
 * use-modal-store: that store carries chat/model payloads and is single-active by
 * design, while the palette is a standalone overlay opened by ⌘K from anywhere.
 */
interface CommandPaletteStore {
  isOpen: boolean;
  /** Counts openings. It keys the palette's form, so every opening starts clean. */
  opening: number;
  open: () => void;
  close: () => void;
}

export const useCommandPaletteStore = create<CommandPaletteStore>((set) => ({
  isOpen: false,
  opening: 0,
  open: () => set((s) => (s.isOpen ? s : { isOpen: true, opening: s.opening + 1 })),
  close: () => set({ isOpen: false }),
}));
