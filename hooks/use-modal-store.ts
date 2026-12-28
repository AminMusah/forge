import { create } from "zustand";

import type { PageRef } from "@/lib/sharing/hugging-face";
import type { ChatSummary, Model } from "@/lib/types";

export type ModalType =
  | "searchChats"
  | "renameChat"
  | "deleteChat"
  | "providers"
  | "removeModel"
  | "openLocalModel"
  | "checkModel"
  | "shareModel"
  | "benchmark";

export interface ModalData {
  chat?: ChatSummary;
  /** For openLocalModel: the local model whose files are replaced. Absent, the files become a new one. For checkModel and shareModel: the model it is about. */
  model?: Model;
  /** For checkModel: run the saved examples at once, because the model's files just changed. */
  rerun?: boolean;
  /** For checkModel: the user described the model themselves, so it opens only once an example has shown what it answers. */
  required?: boolean;
  /** For shareModel: the version of its page on screen. Absent, the latest one is shared. */
  page?: PageRef;
  /** For shareModel: why signing in didn't work, when the user comes back from it. */
  problem?: string;
  /** Size of the weights about to be freed, for the removeModel dialog. */
  size?: string;
  /** Name to show in removeModel when there's no full `model` (e.g. Ollama). */
  name?: string;
  /** Where the weights live, for removeModel's copy. Defaults to "this browser". */
  location?: string;
  /** Overrides removeModel's title/body — for a genuinely destructive case
   * (e.g. Ollama) that needs its own unambiguous warning. */
  title?: string;
  description?: string;
  /** Runs on confirm; the opener owns what removal actually means. */
  onConfirm?: () => void | Promise<void>;
}

interface ModalStore {
  type: ModalType | null;
  data: ModalData;
  isOpen: boolean;
  onOpen: (type: ModalType, data?: ModalData) => void;
  onClose: () => void;
}

export const useModal = create<ModalStore>((set) => ({
  type: null,
  data: {},
  isOpen: false,
  onOpen: (type, data = {}) => set({ isOpen: true, type, data }),
  onClose: () => set({ type: null, isOpen: false }),
}));
