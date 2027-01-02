/**
 * The store layer's double for tests: files in a Map.
 *
 * `atomic-store.ts` reaches the disk through two IPC calls, so a test stands in
 * for the backend rather than for a store module — which is also what lets a
 * test seed a *corrupt* file and assert that nothing overwrites it, and count
 * the bytes a flush writes. The real Rust side is covered by its own tests.
 */
import rules from "../../src-tauri/store-rules.json";
import type { StoreBackend } from "./atomic-store";
import { __setStoreBackendForTests, BACKED_UP_STORES, backupFileNames } from "./atomic-store";

/** Refuse what Rust refuses: a disk kinder than the real one hid that no damaged settings file was ever replaced (59.0). */
function check(rule: keyof typeof rules.rules, name: string): void {
  if (!new RegExp(rules.rules[rule]).test(name)) throw new Error("Invalid store file name");
}

const whole = (text: string, list: boolean) => {
  try {
    const value: unknown = JSON.parse(text);
    return Boolean(value) && typeof value === "object" && Array.isArray(value) === list;
  } catch {
    return false;
  }
};

/** When every backup on the tests' disk was written. */
export const BACKUP_AT = 1_700_000_000_000;

export interface MemoryStoreBackend extends StoreBackend {
  /** The raw text of every file, as the disk would hold it. */
  files: Map<string, string>;
  /** Every write, in order, with the bytes it put on disk. */
  writes: { name: string; bytes: number }[];
  /** Total bytes written, the number a write-amplification test asserts on. */
  bytesWritten(): number;
  /** Write a file's contents (a JSON value, or raw text for a corrupt file). */
  seed(name: string, value: unknown): void;
  /** The file's parsed contents, or null when it does not exist. */
  peek<T>(name: string): T | null;
  /** Make the next write fail, as a full disk would. */
  failNextWrite(error?: Error): void;
  /** Make every write fail, as a full disk would. */
  failWrites(error?: Error): void;
  /** Let writes succeed again. */
  allowWrites(): void;
  /** Forget every file, write and failure. */
  reset(): void;
}

export function createMemoryStoreBackend(): MemoryStoreBackend {
  const files = new Map<string, string>();
  const goodBackup = (name: string) => BACKED_UP_STORES.includes(name) && backupFileNames(name).some((b) => whole(files.get(b) ?? "", false));
  const writes: { name: string; bytes: number }[] = [];
  let failure: Error | null = null;
  let failures = 0;
  let nextFailure: Error | null = null;

  const backend: MemoryStoreBackend = {
    files,
    writes,
    bytesWritten: () => writes.reduce((total, w) => total + w.bytes, 0),
    async read(name: string) {
      check("read", name);
      return files.get(name) ?? null;
    },
    async write(name: string, contents: string) {
      check("write", name);
      if (failure || failures > 0) {
        if (failures > 0) failures -= 1;
        throw failure ?? nextFailure ?? new Error("disk full");
      }
      files.set(name, contents);
      writes.push({ name, bytes: contents.length });
    },
    async list(dir: string) {
      check("list", dir);
      return [...files.keys()].filter((name) => name.startsWith(`${dir}/`)).sort();
    },
    async remove(names: string[]) {
      for (const name of names) check("remove", name);
      for (const name of names) files.delete(name);
      for (const name of names) if (name.endsWith(".damaged")) for (const n of [...files.keys()]) if (n.startsWith(name)) files.delete(n);
    },
    async setAside(name: string) {
      check("setAside", name);
      const text = files.get(name);
      if (text === undefined) return;
      if (whole(text, name.startsWith("chats/"))) throw new Error("the file is not damaged");
      if (goodBackup(name)) throw new Error("it has a good backup");
      let n = 0;
      const copy = () => `${name}.damaged${n > 0 ? `.${n}` : ""}`;
      while (files.has(copy())) n += 1;
      files.set(copy(), text);
      files.delete(name);
    },
    async backup(name: string) {
      return goodBackup(name) ? BACKUP_AT : null;
    },
    seed(name: string, value: unknown) {
      files.set(name, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
    },
    peek<T>(name: string) {
      const raw = files.get(name);
      if (raw === undefined) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    failNextWrite(error = new Error("disk full")) {
      failures += 1;
      nextFailure = error;
    },
    failWrites(error = new Error("disk full")) {
      failure = error;
    },
    allowWrites() {
      failure = null;
      failures = 0;
    },
    reset() {
      files.clear();
      writes.length = 0;
      failure = null;
      failures = 0;
      nextFailure = null;
      // A fresh disk is a fresh session: every store re-reads it (see
      // `__setStoreBackendForTests`).
      __setStoreBackendForTests(backend);
    },
  };
  return backend;
}

/** Install a fresh in-memory backend as the store layer's disk. */
export function useMemoryStoreBackend(): MemoryStoreBackend {
  const backend = createMemoryStoreBackend();
  __setStoreBackendForTests(backend);
  return backend;
}

/**
 * One key of one store file.
 *
 * A store file is a JSON object of keys, and most tests speak about exactly one
 * of them — the blob the store reads and writes. This is that key, so a test can
 * seed and inspect it without repeating the file's shape.
 */
export function storeKey(
  backend: MemoryStoreBackend,
  file: string,
  key: string,
): { seed(value: unknown): void; peek<T = unknown>(): T | undefined } {
  return {
    seed(value) {
      backend.seed(file, { [key]: value });
    },
    peek<T = unknown>() {
      return backend.peek<Record<string, T>>(file)?.[key];
    },
  };
}

/**
 * One store file, as the map of keys it holds.
 *
 * For the stores that keep several keys in one file (the chats keep one per
 * document), where a test wants to seed or inspect the file the way the old
 * plugin's `keys()`/`get()` did.
 */
export function storeFile(
  backend: MemoryStoreBackend,
  file: string,
): {
  keys(): string[];
  has(key: string): boolean;
  size(): number;
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  write(entries: Record<string, unknown>): void;
  clear(): void;
} {
  const read = () => backend.peek<Record<string, unknown>>(file) ?? {};
  // Writing the file from a test is another process having written it: the
  // stores re-read on their next call (see `__setStoreBackendForTests`).
  const commit = (entries: Record<string, unknown>) => {
    backend.seed(file, entries);
    __setStoreBackendForTests(backend);
  };
  return {
    keys: () => Object.keys(read()),
    has: (key) => key in read(),
    size: () => Object.keys(read()).length,
    get: <T = unknown>(key: string) => read()[key] as T | undefined,
    set: (key, value) => commit({ ...read(), [key]: value }),
    write: commit,
    clear: () => commit({}),
  };
}


/** The reader's own files, and what Rust says of one (`record_file_cmd`, held to the shared table by store-rules.test.mjs). */
export function createDocumentFiles(ignoresCase = false) {
  const files = new Map<string, string>();
  const nameOf = (path: string) => (ignoresCase ? [...files.keys()].find((p) => p.toLowerCase() === path.toLowerCase()) : files.has(path) ? path : undefined);
  const driveOf = (path: string) => /^(\/Volumes\/[^/]+\/)(.+)$/.exec(path)?.slice(1) ?? [];
  return {
    /** A drive is taken out, and what puts it back. */
    unplug(drive: string) {
      const on = [...files].filter(([path]) => path.startsWith(drive));
      for (const [path] of on) files.delete(path);
      return () => on.forEach(([path, identity]) => files.set(path, identity));
    },
    put: (path: string, identity: string) => void files.set(nameOf(path) ?? path, identity),
    rename(from: string, to: string) {
      const identity = files.get(nameOf(from)!)!;
      files.delete(nameOf(from)!);
      files.set(to, identity);
    },
    says({ path, openedAs, identity }: { path: string; openedAs?: string; identity?: string }): string {
      const at = nameOf(path);
      if (at === undefined) {
        const [drive, name] = driveOf(path);
        return !drive || [...files.keys()].some((p) => p.startsWith(drive)) || (openedAs && driveOf(openedAs)[1] === name) ? "gone" : "away";
      }
      if (openedAs !== undefined && openedAs !== path && nameOf(openedAs) === at) return "renamed";
      return identity !== undefined && files.get(at) !== identity ? "other" : "there";
    },
  };
}
