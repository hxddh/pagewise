/**
 * The store file layer: one JSON object, written whole, atomically.
 *
 * Six stores and the preferences used to go through `tauri-plugin-store`, whose
 * `save()` is `create_dir_all` + pretty JSON + `fs::write` and whose load error
 * is swallowed (`let _ = store_inner.load()` in its `build_inner`). The 20.0
 * review measured what that costs:
 *
 *   - a torn write — a crash in the middle of `fs::write` — reads back as an
 *     *empty* store, and the next save writes that emptiness over the reader's
 *     file. Marks, findings and chats are the reader's own work;
 *   - a store that failed to load could not be told apart from one that is
 *     empty, so nothing could refuse to overwrite it.
 *
 * This is the replacement, and it keeps the shape the stores already rely on
 * (load once, mutate in memory, write on `save`) while changing three things:
 *
 *   - `save()` goes through the `store_write_cmd` Rust command, which writes a
 *     sibling temp file, fsyncs it, renames it over the target and fsyncs the
 *     directory — so a reader either has the previous copy or the new one,
 *     never half of either;
 *   - a file that exists and cannot be parsed raises `StoreUnreadableError` on
 *     every read *and every write*, so the bytes on disk are never replaced;
 *   - the file name is one path component the Rust side resolves under the app
 *     data directory, so the webview cannot name another path. The plugin's
 *     `load` took a full path and `PathBuf::push` replaces the base directory
 *     when the argument is absolute (`tauri-2.12.3/src/path/mod.rs`), which is
 *     why `store:default` was the widest line in the capability file.
 *
 * The on-disk format is the plugin's: a pretty-printed JSON object, one member
 * per key, a document of marks or findings on one line since 58.0. Existing
 * files load; nothing is migrated.
 */
import { invoke } from "@tauri-apps/api/core";
import { clearStoreUnreadable, noteStoreState, reportStoreUnreadable, storeStates } from "./store-health";

/** The subset of `LazyStore` the stores here use, and all of it they may. */
export interface StoreHandle {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  has(key: string): Promise<boolean>;
  keys(): Promise<string[]>;
  save(): Promise<void>;
}

/**
 * A store file that exists but cannot be read. Thrown by every operation on
 * that file, including `save()`, until it can be read again: overwriting a file
 * this app could not parse is how a torn write turns into data loss.
 */
export class StoreUnreadableError extends Error {
  readonly file: string;
  constructor(file: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`${file} could not be read (${detail}) — it was left untouched`);
    this.name = "StoreUnreadableError";
    this.file = file;
  }
}

/**
 * Where the bytes come from and go. Two calls, because there are two facts to
 * get right: a read that can say "unreadable" rather than "empty", and a write
 * that cannot leave half a file behind.
 */
export interface StoreBackend {
  /** The file's text, or null when it does not exist. Throws when unreadable. */
  read(name: string): Promise<string | null>;
  /** Replace the file's text atomically. */
  write(name: string, contents: string): Promise<void>;
  /**
   * The store file names inside a side directory, and the removal of named
   * files. Part of the backend because they are the same question the other two
   * answer — what is on this disk — and a test standing in for the disk has to
   * answer them too.
   */
  list(dir: string): Promise<string[]>;
  remove(names: string[]): Promise<void>;
  /** Refused for a whole file, for one with a good backup, and for most names. */
  setAside(name: string): Promise<void>;
  /** When the backup a restore would put back was written (0: not known), or null when there is none. */
  backup(name: string): Promise<number | null>;
}

const tauriBackend: StoreBackend = {
  read: (name) => invoke<string | null>("store_read_cmd", { name }),
  write: (name, contents) => invoke("store_write_cmd", { name, contents }),
  list: (dir) => invoke<string[]>("store_list_cmd", { dir }),
  remove: (names) => invoke("store_delete_cmd", { names }),
  setAside: (name) => invoke("store_set_aside_cmd", { name }),
  backup: (name) => invoke<number | null>("store_backup_cmd", { name }),
};

/**
 * The backend tests install, held on `globalThis` rather than in a module
 * variable: several suites call `vi.resetModules()` and re-import the stores,
 * which re-creates this module, and a module-level seam would be lost with it.
 * Production never sets this.
 */
const TEST_BACKEND = "__pagewiseStoreBackend";

function backend(): StoreBackend {
  const injected = (globalThis as Record<string, unknown>)[TEST_BACKEND];
  return (injected as StoreBackend | undefined) ?? tauriBackend;
}

/**
 * Bumped whenever a test installs a backend. A handle loaded under an older
 * generation re-reads: installing a backend means "this is a new disk, as after
 * a restart", which is what a test seeding a file expects to be read. In
 * production nothing bumps it and every handle loads once, as before.
 */
let generation = 0;

/** Test seam: install an in-memory backend (see `store-testkit.ts`), or null. */
export function __setStoreBackendForTests(next: StoreBackend | null): void {
  const g = globalThis as Record<string, unknown>;
  if (next) g[TEST_BACKEND] = next;
  else delete g[TEST_BACKEND];
  generation += 1;
}

/** Waits before a failed read is tried again: a virus scanner or a sync tool holds a file for a moment (53.0). */
const READ_AGAIN_MS = [60, 240];

/** The text of a store file, or null when there is none. Rejects when it is there and cannot be read. */
export async function readStoreFile(name: string): Promise<string | null> {
  for (const wait of READ_AGAIN_MS) {
    try {
      return await backend().read(name);
    } catch {
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  return backend().read(name);
}

/** Replace a store file's text, atomically. */
export function writeStoreFile(name: string, contents: string): Promise<void> {
  return backend().write(name, contents);
}

/** The store area's side directories: one file per kept answer or per document chat. */
export const BODIES_DIR = "finding-bodies";
export const CHATS_DIR = "chats";

/** The side file name a finding's body is kept in. */
export function bodyFileName(id: string): string {
  return `${BODIES_DIR}/${id}.json`;
}

/** The side file name a document's chat history is kept in. */
export function chatFileName(id: string): string {
  return `${CHATS_DIR}/${id}.json`;
}

/** The store file names inside a side directory. */
export function listStoreDir(dir: string): Promise<string[]> {
  return backend().list(dir);
}

/** Delete store files by name. Missing ones are not an error. */
export function deleteStoreFiles(names: string[]): Promise<void> {
  return backend().remove(names);
}

/** Move a damaged file out of the way, its bytes kept beside it. */
export function setStoreFileAside(name: string): Promise<void> {
  return backend().setAside(name);
}

/**
 * Run `write`; when the file is damaged, move it aside and run it again on a new one. For what the reader can choose
 * again, for unfinished words, since 60.0 for what reading makes again, and since 61.0 for the reader's own work of
 * which there is no good backup: refusing every later change left no way out but the file itself.
 */
export async function writeAnew<T>(file: string, runtime: { resetStore(): void }, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (!(err instanceof StoreUnreadableError)) throw err;
    // It has a backup, which is the reader's to put back.
    if (!(await setStoreFileAside(file).then(() => true, () => false))) throw err;
    if (BACKED_UP_STORES.includes(file)) noteStoreState({ file, problem: "damaged", backupAt: null, begunAgain: true });
    runtime.resetStore();
    return write();
  }
}

/** The stores that keep backups (`store_io.rs` BACKED_UP, 38.0; the conversation index since 39.0, what the reader wrote about themselves since 60.0). */
export const BACKED_UP_STORES: readonly string[] = ["marks.json", "findings.json", "pagewise-v3-chats.json", "reader-context.json"];

/** Generations of backup a store in `BACKED_UP_STORES` keeps (`store_io.rs` BACKUP_GENERATIONS). */
export const BACKUP_GENERATIONS = 5;

/** `findings.json` → `findings.bak.json`, `findings.bak.1.json`, …: its backups, newest first. Readable, never writable. */
export function backupFileNames(file: string): string[] {
  const stem = file.replace(/\.json$/, "");
  return Array.from({ length: BACKUP_GENERATIONS }, (_, g) => (g === 0 ? `${stem}.bak.json` : `${stem}.bak.${g}.json`));
}

/**
 * Put a store's newest good backup back in place; false when there is none. The
 * damaged file is kept beside it. Also takes a conversation's own file
 * (`chats/<id>.json`), which keeps backups beside it (39.0).
 */
export function restoreStoreFile(name: string): Promise<boolean> {
  return invoke<boolean>("store_restore_cmd", { name });
}

/** The text of a document of a per-document store, for as long as the document is held. */
const texts = new WeakMap<object, string>();

function documentText(doc: unknown): string {
  // As `JSON.stringify` writes a list's member that has no text.
  if (!doc || typeof doc !== "object") return JSON.stringify(doc) ?? "null";
  let text = texts.get(doc);
  if (text === undefined) texts.set(doc, (text = JSON.stringify(doc)));
  return text;
}

/**
 * A store file's text. Of a per-document store (`{ version, docs }`) only the documents that were replaced since
 * the last save are written out again, each on one line (58.0): with 20,000 marks, one more note held the window for
 * 150 ms, and more than half the file was indents. `document-store.ts` replaces a document and never changes one.
 */
function fileText(map: ReadonlyMap<string, unknown>): string {
  const members: string[] = [];
  for (const [key, value] of map) {
    const { docs, ...rest } = (value ?? {}) as { version?: unknown; docs?: unknown };
    const text =
      Array.isArray(docs) && docs.length > 0 && Object.keys(rest).join() === "version"
        ? `{\n    "version": ${JSON.stringify(rest.version)},\n    "docs": [\n${docs.map(documentText).join(",\n")}\n    ]\n  }`
        : JSON.stringify(value, null, 2)?.replaceAll("\n", "\n  ");
    if (text !== undefined) members.push(`  ${JSON.stringify(key)}: ${text}`);
  }
  return members.length > 0 ? `{\n${members.join(",\n")}\n}\n` : "{}\n";
}

/** Say what can be done about a damaged file (`StoreState`). */
async function noteDamaged(file: string): Promise<void> {
  const state = () => storeStates().find((s) => s.file === file);
  if (!state()) noteStoreState({ file, problem: "damaged" });
  const backupAt = await backend().backup(file).catch(() => undefined);
  const now = state();
  // Begun again, or whole again, since.
  if (backupAt !== undefined && now?.problem === "damaged" && !now.begunAgain) noteStoreState({ ...now, backupAt });
}

/** One store file, loaded at most once and written whole. */
export function createAtomicStore(file: string): StoreHandle {
  /** The parsed file, or null while it has not been read (or could not be). */
  let contents: Map<string, unknown> | null = null;
  /** The generation `contents` was read under — see `__setStoreBackendForTests`. */
  let loadedAt = -1;
  /** The read in flight. Shared, so two first calls cannot both load. */
  let loading: Promise<Map<string, unknown>> | null = null;
  /** Bumped by every mutation; `written` is the revision last saved. */
  let revision = 0;
  let written = 0;
  /** Saves queue behind each other: two writes must not interleave. */
  let writes: Promise<void> = Promise.resolve();

  async function read(): Promise<Map<string, unknown>> {
    const raw = await readStoreFile(file).catch((err) => {
      // Not `StoreUnreadableError`: the settings replace a damaged file, and this one may be whole (53.0).
      reportStoreUnreadable(file, String(err), false);
      throw err;
    });
    if (raw === null || raw === undefined) {
      clearStoreUnreadable(file);
      return new Map();
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw unreadable(err);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw unreadable(new Error("not a JSON object"));
    }
    clearStoreUnreadable(file);
    return new Map(Object.entries(parsed as Record<string, unknown>));
  }

  function unreadable(cause: unknown): StoreUnreadableError {
    const error = new StoreUnreadableError(file, cause);
    // The app has to be able to say which file it could not read — a store that
    // silently reads as empty is the failure this layer exists to end.
    reportStoreUnreadable(file, error.message);
    if (BACKED_UP_STORES.includes(file)) void noteDamaged(file);
    return error;
  }

  function loaded(): Promise<Map<string, unknown>> {
    if (contents && loadedAt === generation) return Promise.resolve(contents);
    if (!loading) {
      const at = generation;
      loading = read().then(
        (map) => {
          loading = null;
          if (at === generation) {
            contents = map;
            loadedAt = at;
          }
          return map;
        },
        (err) => {
          // Not remembered as broken: a file that was moved back into place is
          // read again on the next call.
          loading = null;
          throw err;
        },
      );
    }
    return loading;
  }

  return {
    async get<T>(key: string): Promise<T | undefined> {
      const map = await loaded();
      return map.get(key) as T | undefined;
    },

    async set(key: string, value: unknown): Promise<void> {
      const map = await loaded();
      map.set(key, value);
      revision += 1;
    },

    async delete(key: string): Promise<boolean> {
      const map = await loaded();
      const had = map.delete(key);
      if (had) revision += 1;
      return had;
    },

    async has(key: string): Promise<boolean> {
      const map = await loaded();
      return map.has(key);
    },

    async keys(): Promise<string[]> {
      const map = await loaded();
      return [...map.keys()];
    },

    async save(): Promise<void> {
      // `loaded()` first, always: a file this app could not read is never
      // replaced by what it would have written instead.
      const map = await loaded();
      const at = revision;
      if (at === written) return;
      const text = fileText(map);
      const run = writes.then(() => writeStoreFile(file, text));
      writes = run.then(
        () => undefined,
        () => undefined,
      );
      await run;
      written = Math.max(written, at);
    },
  };
}
