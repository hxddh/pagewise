// Beside `json-store.ts`, not in it: nothing on the welcome screen needs it, and start-up loads that one (51.0).
import type { StoreHandle } from "./atomic-store";
import { reportStoreProblem, reportWriteFailed, reportWriteSucceeded, type WriteKind } from "./store-health";
import { migrateStored, preserveNewer, type Migration } from "./store-migrate";
import { stillThere } from "./file-identity";
import type { StoreRuntime } from "./json-store";

/** A file that cannot be read is tried again after this long, then half as often each time, down to the second. */
const READ_AGAIN_MS = 2_000;
const MAX_READ_AGAIN_MS = 30_000;
/** Documents remembered to have been given their copy. */
const MAX_COPIED = 1_000;

/** A flush this build refused on purpose, already reported as a store problem. */
class HeldBackError extends Error {}

export interface DocumentStoreOptions<Doc, Entry> {
  /** The store's file name, as the reader is told it when a write is held back. */
  file: string;
  /**
   * What the reader calls this store's contents, for the "not saved" toast and
   * indicator when a flush fails (24.0). Omitted, a failure stays silent.
   */
  writeKind?: WriteKind;
  /** Key inside the store's file. */
  key: string;
  /** Current schema version, and how older blobs reach it. */
  version: number;
  migrations: readonly Migration[];
  /**
   * Rewrite a raw blob before it is version-checked — for a later version
   * whose shape this build still reads losslessly (findings v3 → 2, v42.1).
   */
  normalizeRaw?: (raw: unknown) => unknown;
  /** Coalesce a burst of edits into one write. */
  flushDelayMs: number;
  /** Entries kept for one document, and in total across the store. */
  maxPerDoc: number;
  maxTotal: number;
  /** The entries a stored document holds. */
  entriesOf(doc: Doc): Entry[];
  /** A stored document holding exactly `entries`, and the fingerprint with them. */
  build(path: string, entries: Entry[], identity?: string): Doc;
  /** Coerce arbitrary stored data into documents; corrupt input reads as none. */
  sanitize(raw: unknown): Doc[];
  /**
   * The part of a document that lives *beside* the index instead of inside it —
   * the findings store's bodies since 20.0.
   *
   * `externalize` is called with the documents a flush is about to write,
   * before the index is written: it persists whatever belongs in the side
   * files and returns the documents as the index should hold them. Writing the
   * side first is what makes a crash between the two harmless — an orphan body,
   * never a reference to nothing. `prune` then drops the side files no kept
   * document mentions any more.
   */
  sidecar?: {
    externalize(docs: Doc[]): Promise<Doc[]>;
    prune(docs: Doc[]): Promise<void>;
  };
  /** The order entries are held in. */
  sort?: (entries: Entry[]) => Entry[];
  /**
   * A document's stored entries came into memory: when it opened, or later, when a read that had failed
   * went through (53.0). `earlier` are those that were not in memory before.
   */
  onRead?: (path: string, earlier: Entry[]) => void;
  /** Whether a record's original file is still at its path, with this content if given: a copy, not a rename (30.1, v31.2). */
  stillAt?: (path: string, identity?: string) => Promise<boolean>;
  /** These entries for a second document, under ids of their own (54.0). */
  copy?: (entries: Entry[]) => Entry[];
}

export interface DocumentStore<Doc, Entry> {
  /** Everything stored, migrated and validated; read under the lock. */
  documents(): Promise<Doc[]>;
  /** The entries held in memory for `path`, or null if it is not open. */
  cached(path: string): Entry[] | null;
  /** Whether what is held for `path` is all of it, not only what was added while its file could not be read (53.0). */
  complete(path: string): boolean;
  /**
   * Called when a document opens: its unsaved entries when it has any, else
   * null. Reopening also cancels a forget that has not been written yet —
   * those edits are newer than anything the store holds.
   */
  reopen(path: string): Entry[] | null;
  /** Remember the fingerprint the open document was loaded with, to write back. */
  identify(path: string, identity?: string): void;
  /** The stored document for `path`, re-keyed when its fingerprint moved it, with what was made on this content elsewhere. */
  locate(path: string, identity?: string): Promise<Doc | null>;
  /** Whether what `locate` last found for `path` is partly another document's, still to be copied (54.0). */
  copying(path: string): boolean;
  /**
   * Bring a document's stored entries into memory with `read`. When that fails they are not taken for
   * none (53.0): what is added meanwhile is kept but not written, `read` is tried again until it goes
   * through, and only then are the two put together and saved.
   */
  load(path: string, read: () => Promise<Entry[]>): Promise<Entry[]>;
  /** Replace an open document's entries in memory and queue the write. */
  replace(path: string, entries: Entry[]): void;
  /** Forget a closed document now, or after the write of its edits lands. */
  forget(path: string): void;
  /** Write everything queued now (document close, app quit, before stats). */
  flush(): Promise<void>;
  /** Test seam — drop all in-memory state and the store handle. */
  reset(): void;
}

/**
 * The dirty-set-and-flush half of a per-document store.
 *
 * A document's entries are edited in memory and written back as a whole, so
 * every store that works this way asks the same questions: which documents have
 * edits the file does not have yet, when to write them, and what a closed
 * document's copy is worth while its write has not landed. The answers are the
 * same for marks and findings because the risk is the same — the entries are
 * the reader's own work, and nothing may be dropped on the way to disk.
 *
 * `locate` carries the merge the two stores also share: a document stored under
 * another path whose fingerprint matches is the same file renamed, and it is
 * re-keyed rather than duplicated. Once the entries are held (`load`), the
 * old path is emptied in memory and both are marked dirty, so the next flush writes
 * the file where it is now and drops the entry where it was.
 *
 * A file whose name another one has taken ("contract.pdf" kept as "contract-v1.pdf", a new one saved in its place)
 * is found by content too (54.0), but its entries are copied: the new file keeps the record it was opened with.
 */
export function createDocumentStore<Doc extends { path: string; identity?: string }, Entry extends { id: string; identity?: string; places?: readonly { identity?: string }[] }>(
  runtime: StoreRuntime<StoreHandle>,
  options: DocumentStoreOptions<Doc, Entry>,
): DocumentStore<Doc, Entry> {
  const {
    file,
    writeKind,
    key,
    version,
    migrations,
    normalizeRaw = (raw: unknown) => raw,
    flushDelayMs,
    maxPerDoc,
    maxTotal,
    entriesOf,
    build,
    sanitize,
    sidecar,
    sort = (entries) => entries,
    onRead = () => {},
    stillAt = stillThere,
    copy = (entries) => entries.map((e) => ({ ...e, id: crypto.randomUUID() })),
  } = options;

  /** Entries held in memory for open documents, and their fingerprints. */
  const byPath = new Map<string, Entry[]>();
  const identityByPath = new Map<string, string>();
  /** Paths with edits the store does not have yet. */
  const dirty = new Set<string>();
  /**
   * Renamed files found but not yet in memory. The old entry goes only once the new one is held:
   * a flush in between (the document being left saves itself) would erase the record (51.0).
   */
  const moves = new Map<string, { from: string; identity: string }>();
  /** Documents whose content changed since the record was written: the new fingerprint is saved, or a later rename loses them (53.0). */
  const renewed = new Set<string>();
  /** What `locate` found under another document's record: the entries to copy once they are read (54.0). */
  const copies = new Map<string, { identity: string; ids: Set<string> }>();
  /** Copied and not yet noted in the file, where it keeps an emptied record from being filled again. */
  const copied = new Map<string, string>();
  const copiedKey = `${key}Copied`;
  /** Documents whose stored entries are not in memory yet, and how to read them. Never written until they are (53.0). */
  const unread = new Map<string, () => Promise<Entry[]>>();
  const reading = new Map<string, () => Promise<Entry[]>>();
  let readAgainTimer: ReturnType<typeof setTimeout> | null = null;
  let readAgainMs = READ_AGAIN_MS;
  /** Paths currently being written by an in-flight flush (41.0). */
  const flushing = new Set<string>();
  /** Closed documents whose unsaved copy must outlive a failed write (B6). */
  const forgetAfterFlush = new Set<string>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushInFlight: Promise<void> = Promise.resolve();

  /**
   * Documents as stored, and whether a later PageWise wrote them.
   *
   * A later version's record is read as empty and kept aside, and this build
   * must then never write the store: a flush would replace the record with the
   * documents open in memory, and the sidecar's prune would delete the bodies of
   * every other document — the reader's text, gone, on a downgrade (21.0).
   */
  async function readStored(): Promise<{ docs: Doc[]; newer: boolean }> {
    const s = await runtime.store();
    const raw = normalizeRaw(await s.get<unknown>(key));
    const outcome = migrateStored(raw, version, migrations);
    if (outcome.status === "newer") {
      await preserveNewer(s, key, raw).catch(() => {});
      return { docs: [], newer: true };
    }
    return { docs: sanitize(raw), newer: false };
  }

  async function readDocs(): Promise<Doc[]> {
    return (await readStored()).docs;
  }

  async function copiedBefore(): Promise<string[]> {
    const list = await (await runtime.store()).get<unknown>(copiedKey);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  }

  async function writeDocs(docs: Doc[], taken: string[]): Promise<void> {
    const s = await runtime.store();
    if (taken.length > 0) await s.set(copiedKey, [...(await copiedBefore()), ...taken].slice(-MAX_COPIED));
    await s.set(key, { version, docs });
    await s.save();
  }

  function forgetNow(path: string): void {
    if (!forgetAfterFlush.delete(path)) return;
    byPath.delete(path);
    identityByPath.delete(path);
    unread.delete(path);
  }

  /** `entries` as read, those of another document replaced by copies. */
  function received(path: string, entries: Entry[]): Entry[] {
    const taking = copies.get(path);
    if (!copies.delete(path) || !taking) return entries;
    copied.set(path, taking.identity);
    dirty.add(path);
    scheduleFlush();
    const theirs = (e: Entry) => taking.ids.has(e.id);
    return sort([...entries.filter((e) => !theirs(e)), ...copy(entries.filter(theirs))]);
  }

  /** Hold what was read from the store, and queue a write where the stored copy has to follow the file. */
  function hold(path: string, entries: Entry[]): void {
    byPath.set(path, entries);
    const move = moves.get(path);
    moves.delete(path);
    if (renewed.delete(path) && entries.length > 0) {
      dirty.add(path);
      scheduleFlush();
    }
    // Nothing came back for a record that was found: a failed read, not an empty document.
    if (!move || entries.length === 0) return;
    if (!identityByPath.has(path)) identityByPath.set(path, move.identity);
    byPath.set(move.from, []);
    dirty.add(move.from);
    dirty.add(path);
    scheduleFlush();
  }

  /** Read an unread document's entries and put them with what was added since. Rejects while they cannot be read. */
  async function readUnread(path: string): Promise<void> {
    const read = unread.get(path);
    // Already being read: a flush does not wait for a document that is opening.
    if (!read || reading.get(path) === read) return;
    reading.set(path, read);
    const found = await read().finally(() => {
      if (reading.get(path) === read) reading.delete(path);
    });
    if (!unread.has(path)) return;
    unread.delete(path);
    const mine = byPath.get(path) ?? [];
    const ids = new Set(mine.map((e) => e.id));
    const earlier = received(path, found).filter((e) => !ids.has(e.id));
    hold(path, sort([...earlier, ...mine]));
    if (dirty.has(path)) scheduleFlush();
    onRead(path, earlier);
  }

  function scheduleReadAgain(): void {
    if (unread.size === 0) readAgainMs = READ_AGAIN_MS;
    if (unread.size === 0 || readAgainTimer) return;
    readAgainTimer = setTimeout(() => {
      readAgainTimer = null;
      void store.flush();
    }, readAgainMs);
    readAgainMs = Math.min(readAgainMs * 2, MAX_READ_AGAIN_MS);
  }

  let retryCount = 0;
  const MAX_AUTO_RETRIES = 2;

  function scheduleFlush(delayMs = flushDelayMs): void {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void store.flush();
    }, delayMs);
  }

  /** Whether an entry was on this content, before it followed its words into a later version included (55.0). */
  const wasOn = (e: Entry, identity: string) => e.identity === identity || Boolean(e.places?.some((p) => p.identity === identity));

  const store: DocumentStore<Doc, Entry> = {
    documents: () => runtime.withStoreLock(readDocs),

    cached: (path) => byPath.get(path) ?? null,

    complete: (path) => byPath.has(path) && !unread.has(path),

    reopen(path) {
      forgetAfterFlush.delete(path);
      if ((dirty.has(path) || flushing.has(path)) && byPath.has(path)) return byPath.get(path)!;
      return null;
    },

    identify(path, identity) {
      if (identity) identityByPath.set(path, identity);
      else identityByPath.delete(path);
    },

    async locate(path, identity) {
      return runtime.withStoreLock(async () => {
        const docs = await readDocs();
        const found = docs.find((d) => d.path === path) ?? null;
        copies.delete(path);
        if (!identity) return found;
        if (found && found.identity !== identity) renewed.add(path);
        const held = found ? entriesOf(found) : [];
        if (found?.identity === identity || held.some((e) => wasOn(e, identity))) return found;
        const withHeld = (entries: Entry[]) => build(path, [...held, ...entries], identity);
        const same = docs.filter((d) => d.identity === identity);
        for (const d of same) {
          if (await stillAt(d.path)) continue;
          moves.set(path, { from: d.path, identity });
          return found ? withHeld(entriesOf(d)) : d;
        }
        for (const d of same) if (await stillAt(d.path, identity)) return found;
        if ((await copiedBefore()).includes(`${identity} ${path}`)) return found;
        // Another file has the name now: all it had when it was this one or, opened since, what was made on this content.
        const theirs =
          same.length > 0
            ? entriesOf(same[0]!)
            : (docs.map((d) => entriesOf(d).filter((e) => wasOn(e, identity))).find((es) => es.length > 0) ?? []);
        if (theirs.length === 0) return found;
        copies.set(path, { identity, ids: new Set(theirs.map((e) => e.id)) });
        return withHeld(theirs);
      });
    },

    copying: (path) => copies.has(path),

    async load(path, read) {
      try {
        if (store.complete(path)) {
          // Held whole already (a reload): a failed read changes nothing, and an edit made during it stands.
          const found = await read();
          if (!dirty.has(path) && !flushing.has(path)) {
            const held = new Set(byPath.get(path)?.map((e) => e.id));
            const copying = store.copying(path);
            hold(path, received(path, found));
            onRead(path, copying ? byPath.get(path)!.filter((e) => !held.has(e.id)) : []);
          }
        } else {
          unread.set(path, read);
          await readUnread(path);
        }
      } catch {
        if (unread.has(path) && !byPath.has(path)) byPath.set(path, []);
        scheduleReadAgain();
      }
      return byPath.get(path) ?? [];
    },

    replace(path, entries) {
      retryCount = 0;
      byPath.set(path, entries);
      dirty.add(path);
      scheduleFlush();
    },

    forget(path) {
      forgetAfterFlush.add(path);
      if (!dirty.has(path) && !flushing.has(path)) forgetNow(path);
    },

    async flush() {
      if (unread.size > 0) {
        await Promise.all([...unread.keys()].map((path) => readUnread(path).catch(() => {})));
        scheduleReadAgain();
      }
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      const paths = [...dirty].filter((path) => !unread.has(path));
      // The reader was told the file could not be read; the header says that what was added is not saved.
      if (paths.length < dirty.size && writeKind) reportWriteFailed(file, writeKind, { toast: false });
      if (paths.length === 0) {
        await flushInFlight;
        return;
      }
      for (const path of paths) {
        dirty.delete(path);
        flushing.add(path);
      }
      flushInFlight = runtime
        .withStoreLock(async () => {
          const { docs, newer } = await readStored();
          if (newer) {
            reportStoreProblem(file, "newer");
            if (writeKind) reportWriteFailed(file, writeKind, { toast: false });
            throw new HeldBackError(`${file} was written by a later PageWise`);
          }
          const before = new Map(docs.map((d) => [d.path, d] as const));
          const stored = new Map(before);
          for (const path of paths) {
            // Not in memory: nothing here to write, and an empty list would read
            // as "the reader removed them all" (16.0).
            if (!byPath.has(path)) continue;
            const entries = byPath.get(path)!;
            if (entries.length === 0) stored.delete(path);
            else {
              const identity = identityByPath.get(path) ?? stored.get(path)?.identity;
              stored.set(path, build(path, entries.slice(0, maxPerDoc), identity));
            }
          }
          const touched = new Set(paths);
          let total = 0;
          for (const doc of stored.values()) if (!touched.has(doc.path)) total += entriesOf(doc).length;
          const refused: string[] = [];
          for (const path of paths) {
            const doc = stored.get(path);
            if (!doc) continue;
            const n = entriesOf(doc).length;
            if (total + n <= maxTotal) {
              total += n;
              continue;
            }
            refused.push(path);
            const previous = before.get(path);
            if (previous) {
              stored.set(path, previous);
              total += entriesOf(previous).length;
            } else stored.delete(path);
          }
          const kept = [...stored.values()];
          const index = sidecar ? await sidecar.externalize(kept) : kept;
          const taken = paths.filter((path) => copied.has(path) && !refused.includes(path));
          await writeDocs(index, taken.map((path) => `${copied.get(path)} ${path}`));
          for (const path of taken) copied.delete(path);
          if (sidecar) await sidecar.prune(kept).catch(() => {});
          if (refused.length > 0) {
            for (const path of refused) dirty.add(path);
            reportStoreProblem(file, "full");
            if (writeKind) reportWriteFailed(file, writeKind, { toast: false });
          } else {
            retryCount = 0;
            if (writeKind && ![...dirty].some((path) => unread.has(path))) reportWriteSucceeded(file);
          }
        })
        .catch((err) => {
          for (const path of paths) dirty.add(path);
          if (!(err instanceof HeldBackError)) {
            if (writeKind) reportWriteFailed(file, writeKind);
            if (retryCount < MAX_AUTO_RETRIES) {
              retryCount += 1;
              scheduleFlush(flushDelayMs * 2 ** retryCount);
            }
          }
        })
        .finally(() => {
          for (const path of paths) {
            flushing.delete(path);
            if (!dirty.has(path)) forgetNow(path);
          }
        });
      await flushInFlight;
    },

    reset() {
      retryCount = 0;
      forgetAfterFlush.clear();
      moves.clear();
      renewed.clear();
      copies.clear();
      copied.clear();
      unread.clear();
      reading.clear();
      readAgainMs = READ_AGAIN_MS;
      if (readAgainTimer) clearTimeout(readAgainTimer);
      readAgainTimer = null;
      byPath.clear();
      identityByPath.clear();
      dirty.clear();
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      runtime.resetStore();
    },
  };

  return store;
}
