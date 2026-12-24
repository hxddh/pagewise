/**
 * The parts every JSON-backed store in the app repeats.
 *
 * Six stores — allowed paths, recent files, the page index, marks, findings,
 * chats — and the preferences are each one file with one key, opened lazily,
 * and each serialises its mutations through its own promise chain: two
 * read-modify-write cycles that interleave lose one of them to last-write-wins.
 * Written per store, the lock alone was six byte-identical copies and a renamed
 * seventh, and every one of them had to be got right on its own. The stores that
 * are edited in bursts repeat more: a dirty set, a debounced flush, a retry that
 * keeps unsaved work until a write lands, and a reset hook for tests.
 *
 * This module owns those parts. What stays in a store is what actually differs:
 * its schema, its validation and merge rules for a document's entries, and the
 * queries over them.
 *
 * The handle these runtimes open is `atomic-store.ts`'s, not the store plugin's:
 * one file, written whole through a temp file and a rename, with a file that
 * cannot be read refused rather than read as empty. See that module for what the
 * plugin's `save()` and swallowed load error cost.
 */

export interface StoreRuntime<Handle> {
  /** The handle for this store's file, opened on first use. */
  store(): Promise<Handle>;
  /** Run a mutation after every one queued before it has settled. */
  withStoreLock<T>(fn: () => Promise<T>): Promise<T>;
  /** Drop the handle so the next use opens again — tests only. */
  resetStore(): void;
  /** Drop the lock's queue — tests only. */
  resetLock(): void;
}

/**
 * The store handle and the write lock for one file.
 *
 * `open` runs on first use, and again after it fails: a store that could not be
 * opened must not be remembered as broken for the rest of the session. Nothing
 * is created before a caller asks for it, so a module that is imported but
 * never used touches no disk.
 *
 * The lock is a promise chain, not a flag: every mutation is queued behind the
 * one before it and inherits its failure, so a caller that rejects cannot strand
 * the queue. `fn` is also passed as the rejection handler, which is what keeps
 * the chain running after a failed write.
 *
 * One runtime per file, never shared across files: two stores have no reason to
 * wait for each other, and their writes go to different files anyway.
 */
export function createStoreRuntime<Handle>(open: () => Handle | Promise<Handle>): StoreRuntime<Handle> {
  let handle: Promise<Handle> | null = null;
  let lockTail: Promise<unknown> = Promise.resolve();
  return {
    store() {
      if (!handle) {
        // Opened through an async call, so a synchronous throw is a rejected
        // promise like any other failed open, and the next call retries.
        handle = (async () => open())().catch((err) => {
          handle = null;
          throw err;
        });
      }
      return handle;
    },
    withStoreLock(fn) {
      const result = lockTail.then(fn, fn);
      lockTail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    resetStore() {
      handle = null;
    },
    resetLock() {
      lockTail = Promise.resolve();
    },
  };
}

/**
 * Subscribers to a store's per-document changes.
 *
 * `notify` swallows what a subscriber throws: a misbehaving one is a bug in a
 * view, and a store update is not the place to surface it.
 */
export interface PathListeners {
  subscribe(listener: (path: string) => void): () => void;
  notify(path: string): void;
  clear(): void;
}

export function createPathListeners(): PathListeners {
  const listeners = new Set<(path: string) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify(path) {
      for (const listener of listeners) {
        try {
          listener(path);
        } catch {
          // A misbehaving subscriber must not break the update.
        }
      }
    },
    clear() {
      listeners.clear();
    },
  };
}
