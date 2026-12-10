import { useEffect, useSyncExternalStore } from "react";

/**
 * A module the app shell uses but must not load at boot (42.x).
 *
 * `scripts/check-bundle.mjs` holds the cold-boot closure to a budget, and a
 * static import of, say, the verification engine puts all of it there for a
 * window that has no document open yet. This holds the `import()` once, and
 * tells the components that read it when it arrives, so a render can use the
 * module synchronously from then on and draw nothing extra until then.
 */
export interface LazyModule<T> {
  /** The module, once loaded; `null` before. */
  get(): T | null;
  /** Start loading, once. A failed load may be retried by the next call. */
  load(): void;
  subscribe(listener: () => void): () => void;
}

export function lazyModule<T>(importer: () => Promise<T>): LazyModule<T> {
  let value: T | null = null;
  let started = false;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    load() {
      if (started) return;
      started = true;
      importer().then(
        (loaded) => {
          value = loaded;
          for (const listener of [...listeners]) listener();
        },
        () => {
          // A chunk that failed to fetch (an update mid-session) is asked
          // for again by the next render that wants it.
          started = false;
        },
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** `mod`, loading it once `wanted` is true; `null` until it has arrived. */
export function useLazyModule<T>(mod: LazyModule<T>, wanted: boolean): T | null {
  const value = useSyncExternalStore(mod.subscribe, mod.get);
  useEffect(() => {
    if (wanted) mod.load();
  }, [mod, wanted]);
  return value;
}
