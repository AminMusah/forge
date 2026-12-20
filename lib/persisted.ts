import { persist, type PersistOptions } from "zustand/middleware";
import type { StateCreator } from "zustand";

/**
 * The one way a store reaches localStorage. `Stored` is everything that
 * persists, and the only part of the state storage can overwrite, so a field
 * code owns can't come back from an old copy unless `Stored` names it.
 */
export interface PersistedOptions<S, Stored extends Partial<S>>
  extends Pick<PersistOptions<S, Stored>, "storage" | "onRehydrateStorage"> {
  name: string;
  /** Bump it when `Stored` changes shape; `migrate` then reads the old one. */
  version: number;
  partialize: (state: S) => Stored;
  /** Reads a stored value written at an older version. */
  migrate: (stored: unknown, version: number) => Stored;
  /** Reads a stored value at this version. Storage is outside the type system, so this is untrusted JSON. */
  parse: (stored: unknown) => Stored;
}

export function persisted<S, Stored extends Partial<S>>(
  initializer: StateCreator<S, [["zustand/persist", unknown]], []>,
  { name, version, partialize, migrate, parse, ...rest }: PersistedOptions<S, Stored>
) {
  return persist<S, [], [], Stored>(initializer, {
    ...rest,
    name,
    version,
    partialize,
    migrate,
    // Hydration waits for HydrationGate's mount effect, so the server's render
    // and the client's first render agree.
    skipHydration: true,
    merge: (stored, current) => (stored === undefined ? current : { ...current, ...parse(stored) }),
  });
}
