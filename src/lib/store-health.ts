/**
 * Files this session could not read, so the app can say so out loud.
 *
 * The stores all answer a failed read the only way they can: the reader's marks
 * load as none, the index cache misses, the record is empty. Until 20.0 that
 * was indistinguishable from "there is nothing stored", because the plugin
 * swallowed the parse error and handed back an empty map — and the next save
 * wrote that emptiness over the file.
 *
 * `atomic-store.ts` now raises `StoreUnreadableError` instead, and the stores
 * keep their behaviour (a corrupt cache must not block opening a document). The
 * one thing they cannot do is tell the reader. That is this module: one entry
 * per file, reported once, subscribed to by the app shell, which shows it as a
 * toast. Nothing here carries stored content — only the file name and why the
 * read failed.
 */
export interface UnreadableStore {
  /** The store file's name, e.g. `marks.json`. */
  file: string;
  message: string;
  /** False when the read itself failed: the file may be whole, and an older copy must not replace it (53.0). */
  damaged?: boolean;
}

const unreadable = new Map<string, string>();
const listeners = new Set<(store: UnreadableStore) => void>();

/** Record that `file` could not be read. The first report per file wins. */
export function reportStoreUnreadable(file: string, message: string, damaged = true): void {
  if (unreadable.has(file)) return;
  unreadable.set(file, message);
  const entry = { file, message, damaged };
  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
      // A misbehaving subscriber must not break a store read.
    }
  }
}

/**
 * Why a store held a write back, when that is not a failed read: `newer`, the
 * file was written by a later PageWise, so this build reads it as empty and
 * never writes it (a write would replace the reader's record). Nothing on disk
 * is lost, and the reader must hear that what they just did is not saved (21.0).
 */
export type StoreProblem = "newer";

export interface StoreProblemReport {
  file: string;
  problem: StoreProblem;
}

/** Each (kind, file) reported. */
const problems = new Set<string>();
const problemListeners = new Set<(report: StoreProblemReport) => void>();

/** Record that `file` held a write back. Reported once per file and kind: nothing the reader does here changes it. */
export function reportStoreProblem(file: string, problem: StoreProblem): void {
  const id = `${problem}:${file}`;
  if (problems.has(id)) return;
  problems.add(id);
  for (const listener of problemListeners) {
    try {
      listener({ file, problem });
    } catch {
      // A misbehaving subscriber must not break a flush.
    }
  }
}

/** Called for each store problem reported while subscribed. */
export function subscribeStoreProblem(
  listener: (report: StoreProblemReport) => void,
): () => void {
  problemListeners.add(listener);
  return () => {
    problemListeners.delete(listener);
  };
}

/** Forget a report — the file was read successfully after all. */
export function clearStoreUnreadable(file: string): void {
  unreadable.delete(file);
  const state = states.find((s) => s.file === file);
  if (state?.problem === "damaged" && !state.begunAgain) dismissStoreState(file);
}

/**
 * What is the matter with a file of the reader's own work, for as long as it is (61.0). The toast said it once, and
 * with it went the only way to put a backup back.
 */
export interface StoreState {
  file: string;
  /** `newer`: a later PageWise wrote it. It is read as empty, and never written. */
  problem: "damaged" | StoreProblem;
  /** When the copy a restore puts back was written, 0 when that is not known; null: there is none; absent: not looked yet. */
  backupAt?: number | null;
  /** There was no good backup: the damaged file is kept beside a new one, and what is made from now on is saved. */
  begunAgain?: true;
}

/** Replaced, never changed: `useSyncExternalStore` compares it. */
let states: readonly StoreState[] = [];
const stateListeners = new Set<() => void>();

function setStates(next: readonly StoreState[]): void {
  states = next;
  for (const listener of stateListeners) listener();
}

export function noteStoreState(state: StoreState): void {
  const before = states.find((s) => s.file === state.file);
  if (before && before.problem === state.problem && before.backupAt === state.backupAt && before.begunAgain === state.begunAgain) return;
  setStates([...states.filter((s) => s !== before), state]);
}

/** The same array until something changes. */
export function storeStates(): readonly StoreState[] {
  return states;
}

export function subscribeStoreStates(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => void stateListeners.delete(listener);
}

/** The reader has read it. A file still damaged is noted again by the next read of it. */
export function dismissStoreState(file: string): void {
  if (states.some((s) => s.file === file)) setStates(states.filter((s) => s.file !== file));
}

/** Every file currently reported unreadable, in report order. */
export function unreadableStores(): UnreadableStore[] {
  return [...unreadable.entries()].map(([file, message]) => ({ file, message }));
}

/** Called for each file that becomes unreadable while subscribed. */
export function subscribeStoreUnreadable(
  listener: (store: UnreadableStore) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The writes whose failure the reader must hear about (24.0): the
 * conversation's autosave, the reader's marks, and the record's findings.
 *
 * Until 24.0 a failed conversation autosave was a console warning in dev builds
 * only, and a failed marks or findings flush was re-queued without a word — so
 * a disk that had stopped accepting writes looked exactly like one that had
 * not, until the reader reopened the document and found their work missing.
 * The stores keep retrying as before; this is only the telling.
 */
export type WriteKind = "conversation" | "annotations" | "findings";

const failedByStore = new Map<string, WriteKind>();
let failedWrites: readonly WriteKind[] = [];
const writeListeners = new Set<(change: WriteHealthChange) => void>();

export interface WriteHealthChange {
  kind: WriteKind;
  /** True when this kind just started failing, false when it saved again. */
  failed: boolean;
}

function notifyWrite(change: WriteHealthChange): void {
  for (const listener of writeListeners) {
    try {
      listener(change);
    } catch {
      // A misbehaving subscriber must not break a save.
    }
  }
}

function syncFailedWrites(): void {
  const next: WriteKind[] = [];
  for (const k of failedByStore.values()) {
    if (!next.includes(k)) next.push(k);
  }
  if (next.length !== failedWrites.length || next.some((k, i) => k !== failedWrites[i])) {
    failedWrites = next;
  }
}

const WRITE_KINDS = new Set<string>(["conversation", "annotations", "findings"]);

/**
 * Record a failed write. Supports `(storeFile, kind)` (per-store tracking so B
 * succeeding never clears A's failure) as well as legacy `(kind)`.
 */
export function reportWriteFailed(
  storeOrKind: string,
  maybeKind?: WriteKind,
  options?: { toast?: boolean },
): void {
  const isLegacy = maybeKind === undefined && WRITE_KINDS.has(storeOrKind);
  const storeKey = isLegacy ? storeOrKind : storeOrKind;
  const kind: WriteKind = isLegacy ? (storeOrKind as WriteKind) : maybeKind!;
  const wasKindFailed = failedWrites.includes(kind);
  failedByStore.set(storeKey, kind);
  syncFailedWrites();
  if (!wasKindFailed && options?.toast !== false) {
    notifyWrite({ kind, failed: true });
  } else if (!wasKindFailed && options?.toast === false) {
    // Silent header indicator (`newer` already showed its own toast).
    notifyWrite({ kind, failed: false });
  }
}

/** Record that a write landed — clears its store's "not saved" state. */
export function reportWriteSucceeded(storeOrKind: string): void {
  const kind = failedByStore.get(storeOrKind);
  if (!kind) {
    // Also support clearing by WriteKind directly when legacy callers used `reportWriteFailed(kind)`.
    if (WRITE_KINDS.has(storeOrKind)) {
      let removed = false;
      for (const [k, v] of [...failedByStore.entries()]) {
        if (v === storeOrKind) {
          failedByStore.delete(k);
          removed = true;
        }
      }
      if (removed) {
        syncFailedWrites();
        notifyWrite({ kind: storeOrKind as WriteKind, failed: false });
      }
    }
    return;
  }
  failedByStore.delete(storeOrKind);
  syncFailedWrites();
  if (!failedWrites.includes(kind)) {
    notifyWrite({ kind, failed: false });
  }
}

/**
 * The kinds whose most recent write failed, in the order they started failing.
 * The same array until something changes (`useSyncExternalStore` needs that).
 */
export function unsavedWrites(): readonly WriteKind[] {
  return failedWrites;
}

/** Called each time a kind starts failing or saves again. */
export function subscribeWriteHealth(listener: (change: WriteHealthChange) => void): () => void {
  writeListeners.add(listener);
  return () => {
    writeListeners.delete(listener);
  };
}

/** Test seam — drop every report and subscriber. */
export function __resetStoreHealthForTests(): void {
  unreadable.clear();
  states = [];
  stateListeners.clear();
  listeners.clear();
  problems.clear();
  problemListeners.clear();
  failedByStore.clear();
  failedWrites = [];
  writeListeners.clear();
}
