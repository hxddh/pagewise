// Beside `json-store.ts`, not in it: nothing on the welcome screen needs it, and start-up loads that one (51.0).
import { StoreUnreadableError, writeAnew, type StoreHandle } from "./atomic-store";
import { noteStoreState, reportWriteFailed, reportWriteSucceeded, type WriteKind } from "./store-health";
import { migrateStored, type Migration } from "./store-migrate";
import { stillThere } from "./file-identity";
import type { StoreRuntime } from "./json-store";
import { recordFree, recordHeld } from "./record-hold";

/** A file that cannot be read is tried again after this long, then half as often each time, down to the second. */
const READ_AGAIN_MS = 2_000;
const MAX_READ_AGAIN_MS = 30_000;
/** The longest pause before a write that failed is tried again; each is twice the one before (57.0). */
const MAX_RETRY_MS = 60_000;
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
  stillAt?: typeof stillThere;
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
  /** The open document's file has other content now, and is not read again yet: its record is found by that one (61.0). */
  follow(path: string, identity: string): void;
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
  /**
   * The stored record of `path` goes under `to`, as one of a document with this content, in one write; the document open
   * as `path` is another one and begins with none (61.0). Rejects, with nothing changed, when it cannot be written.
   */
  park(path: string, to: string, identity: string): Promise<void>;
  /**
   * Put the record stored under `from` with the open document's own, in one write that also takes it from there (61.0).
   * `read` completes the entries. False while it is not on disk; the next flush tries again.
   */
  adopt(from: string, path: string, read?: (entries: Entry[]) => Promise<Entry[]>): Promise<boolean>;
  /** Whether a later PageWise wrote the file: nothing of this one's may be written there. */
  newer(): Promise<boolean>;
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
  const moves = new Map<string, { from: string; identity: string; ids: Set<string> }>();
  /** A renamed file still open under its old name: its record is with the new one, and what is added until it closes goes there too (58.0). */
  const handed = new Map<string, { to: string; as: Set<Entry> }>();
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
  /** Paths being written by flushes in flight (41.0), and how many: one that ends does not end the next (59.0). */
  const flushing = new Map<string, number>();
  /**
   * Names a document no longer has, its record given to the new one, where the file may not say so yet. Renamed back
   * within that time it opened empty, and took no change (59.0).
   */
  const away = new Set<string>();
  /** Closed documents whose unsaved copy must outlive a failed write (B6). */
  const forgetAfterFlush = new Set<string>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushInFlight: Promise<void> = Promise.resolve();

  /** What the file holds, checked: once, not at every save (58.0). A document in it is never changed, only replaced. */
  let known: { stored: unknown; docs: Doc[] } | null = null;
  /** The side files were looked through for ones nothing names. */
  let pruned = false;

  /**
   * Documents as stored, and whether a later PageWise wrote them.
   *
   * A later version's record is read as empty, and this build must then never
   * write the store, not even to keep a copy in it (61.0): a flush would replace the record with the
   * documents open in memory, and the sidecar's prune would delete the bodies of
   * every other document — the reader's text, gone, on a downgrade (21.0).
   */
  async function readStored(): Promise<{ docs: Doc[]; newer: boolean }> {
    const s = await runtime.store();
    const stored = await s.get<unknown>(key);
    if (known && known.stored === stored) return { docs: known.docs, newer: false };
    const raw = normalizeRaw(stored);
    const outcome = migrateStored(raw, version, migrations);
    if (outcome.status === "newer") {
      noteStoreState({ file, problem: "newer" });
      return { docs: [], newer: true };
    }
    known = { stored, docs: sanitize(raw) };
    return { docs: known.docs, newer: false };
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
    const stored = { version, docs };
    await s.set(key, stored);
    known = { stored, docs };
    await s.save();
  }

  const beingWritten = (path: string) => dirty.has(path) || flushing.has(path);

  /**
   * Documents as they are: what is held and not written yet, where the file has it as it was (58.0). A file
   * renamed while it was open lost what had been added since the last write, for its record was moved as stored.
   */
  function asHeld(docs: Doc[], but: string): Doc[] {
    const now = new Map(docs.map((d) => [d.path, d] as const));
    for (const path of new Set([...dirty, ...flushing.keys()])) {
      const mine = byPath.get(path);
      if (!mine || path === but) continue;
      const before = now.get(path);
      const ids = new Set(mine.map((e) => e.id));
      const entries = unread.has(path) && before ? [...entriesOf(before).filter((e) => !ids.has(e.id)), ...mine] : mine;
      if (entries.length === 0) now.delete(path);
      else now.set(path, build(path, entries, identityByPath.get(path) ?? before?.identity));
    }
    return [...now.values()];
  }

  /** The old name's record goes from the file: what was added or removed under it while it stayed open is so with the new one first (58.0). */
  function handOver(path: string): void {
    const given = handed.get(path);
    if (!handed.delete(path) || !given) return;
    const mine = byPath.get(path) ?? [];
    const late = mine.filter((e) => !given.as.has(e));
    const kept = new Set(mine.map((e) => e.id));
    const gone = [...given.as].filter((e) => !kept.has(e.id));
    const changed = late.length > 0 || gone.length > 0;
    const there = byPath.get(given.to);
    if (changed) {
      if (!there) return;
      const ids = new Set([...late, ...gone].map((e) => e.id));
      byPath.set(given.to, sort([...there.filter((e) => !ids.has(e.id)), ...late]));
      dirty.add(given.to);
    }
    leftEmpty(path);
    scheduleFlush();
    if (changed) onRead(given.to, []);
    // Closed before this one, and kept for what was still to come.
    if (!beingWritten(given.to)) forgetNow(given.to);
  }

  function leftEmpty(path: string): void {
    byPath.set(path, []);
    dirty.add(path);
    away.add(path);
  }

  function forgetNow(path: string): void {
    // What it holds is about to be another path's, or another path's is about to be its own.
    if ([...moves.values()].some((m) => m.from === path) || [...handed.values()].some((h) => h.to === path)) return;
    if (!forgetAfterFlush.delete(path)) return;
    const move = moves.get(path);
    moves.delete(path);
    if (move && !beingWritten(move.from)) forgetNow(move.from);
    byPath.delete(path);
    away.delete(path);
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
    away.delete(path);
    const move = moves.get(path);
    moves.delete(path);
    if (renewed.delete(path) && entries.length > 0) {
      dirty.add(path);
      scheduleFlush();
    }
    // Nothing came back for a record that was found: a failed read, not an empty document.
    if (!move || entries.length === 0) return;
    if (!identityByPath.has(path)) identityByPath.set(path, move.identity);
    const live = byPath.get(move.from);
    if (live) {
      // As it is now, not as it was when it was read.
      const ids = new Set(live.map((e) => e.id));
      const read = unread.has(move.from) ? entries.filter((e) => !ids.has(e.id)) : entries.filter((e) => !move.ids.has(e.id));
      byPath.set(path, sort([...read, ...live]));
    }
    // Not read under the old name any more: after the next rename it took the record from the new one (60.0).
    unread.delete(move.from);
    dirty.add(path);
    if (live && !forgetAfterFlush.has(move.from)) {
      handed.set(move.from, { to: path, as: new Set(live) });
    } else {
      leftEmpty(move.from);
    }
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

  /** Writes that failed in a row. While there are any, what waits is tried again until it is saved (57.0). */
  let failures = 0;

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
      if (away.has(path)) byPath.delete(path);
      if (beingWritten(path) && byPath.has(path)) return byPath.get(path)!;
      return null;
    },

    identify(path, identity) {
      // Saved again while its record is being written, which has the content it had before (60.0).
      if (identity && identity !== identityByPath.get(path) && flushing.has(path) && byPath.has(path)) {
        dirty.add(path);
        scheduleFlush();
      }
      if (identity) identityByPath.set(path, identity);
      else identityByPath.delete(path);
    },

    follow(path, identity) {
      if (!byPath.has(path) || identityByPath.get(path) === identity) return;
      identityByPath.set(path, identity);
      dirty.add(path);
      scheduleFlush();
    },

    async locate(path, identity) {
      await recordFree(path);
      return runtime.withStoreLock(async () => {
        const docs = asHeld(await readDocs(), path).filter((d) => d.path !== path || !away.has(path));
        const found = docs.find((d) => d.path === path) ?? null;
        copies.delete(path);
        if (!identity) return found;
        if (found && found.identity !== identity) renewed.add(path);
        const held = found ? entriesOf(found) : [];
        if (found?.identity === identity || held.some((e) => wasOn(e, identity))) return found;
        const withHeld = (entries: Entry[]) => build(path, [...held, ...entries], identity);
        const same = docs.filter((d) => d.identity === identity);
        for (const d of same) {
          if (await stillAt(d.path, undefined, path)) continue;
          moves.set(path, { from: d.path, identity, ids: new Set(entriesOf(d).map((e) => e.id)) });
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

    async park(path, to, identity) {
      await store.flush();
      await runtime.withStoreLock(async () => {
        // One not read yet: what was added since this opening is the new document's. What was added before, while the file
        // could not be read, is the old one's, and so is the read still waiting: done later, it would bring that record back.
        const waiting = unread.has(path) && !reading.has(path);
        const added = waiting ? (byPath.get(path) ?? []).filter((e) => wasOn(e, identity)) : [];
        const mine = unread.has(path) ? undefined : byPath.get(path);
        if (mine && beingWritten(path)) throw new Error("not saved yet");
        const { docs, newer } = await readStored();
        const found = docs.find((d) => d.path === path);
        if (newer) return;
        const theirs = sort([...(found ? entriesOf(found) : []), ...added]);
        if (theirs.length === 0) {
          if (waiting) unread.delete(path);
          return;
        }
        const before = docs.find((d) => d.path === to);
        const ids = new Set(theirs.map((e) => e.id));
        const entries = [...(before ? entriesOf(before).filter((e) => !ids.has(e.id)) : []), ...theirs];
        const next = [...docs.filter((d) => d !== found && d !== before), build(to, entries, identity)];
        await writeDocs(sidecar && added.length > 0 ? await sidecar.externalize(next) : next, []).catch(async (err) => {
          // The file has it where it was: so has the store.
          await (await runtime.store()).set(key, { version, docs });
          known = null;
          throw err;
        });
        if (waiting) unread.delete(path);
        if (!mine && !waiting) return;
        const old = new Set(mine ?? added);
        const late = (byPath.get(path) ?? []).filter((e) => !old.has(e));
        byPath.set(path, late);
      });
    },

    async adopt(from, path, read = async (entries) => entries) {
      if (!store.complete(path)) return false;
      const found = (await store.documents()).find((d) => d.path === from);
      if (found) {
        const entries = await read(entriesOf(found));
        const held = new Set(byPath.get(path)?.map((e) => e.id));
        const added = entries.filter((e) => !held.has(e.id));
        store.replace(path, sort([...added, ...(byPath.get(path) ?? [])]));
        leftEmpty(from);
        forgetAfterFlush.add(from);
        onRead(path, added);
      }
      await store.flush();
      return !beingWritten(path) && !beingWritten(from);
    },

    newer: () => runtime.withStoreLock(async () => (await readStored()).newer),

    async load(path, read) {
      try {
        if (store.complete(path)) {
          // Held whole already (a reload): a failed read changes nothing, and an edit made during it stands.
          const found = await read();
          if (!beingWritten(path)) {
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
      byPath.set(path, entries);
      away.delete(path);
      dirty.add(path);
      // Now, not at the end of a long pause after a failure.
      if (failures > 0 && flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      scheduleFlush();
    },

    forget(path) {
      handOver(path);
      forgetAfterFlush.add(path);
      if (!beingWritten(path)) forgetNow(path);
    },

    async flush() {
      if (unread.size > 0) {
        // One on hold waits for who it belongs to, and that for this.
        const readAll = () => Promise.all([...unread.keys()].filter((path) => !recordHeld(path)).map((path) => readUnread(path).then(() => null, (err: unknown) => err)));
        // Damaged, and nothing to put back: what was added waited for a file that nobody could mend (61.0).
        if ((await readAll()).some((err) => err instanceof StoreUnreadableError) && [...dirty].some((path) => unread.has(path))) {
          await runtime.withStoreLock(() => writeAnew(file, runtime, readStored)).then(readAll, () => {});
        }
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
        flushing.set(path, (flushing.get(path) ?? 0) + 1);
      }
      flushInFlight = runtime
        .withStoreLock(async () => {
          const { docs, newer } = await readStored();
          if (newer) {
            if (writeKind) reportWriteFailed(file, writeKind, { toast: false });
            throw new HeldBackError(`${file} was written by a later PageWise`);
          }
          const stored = new Map(docs.map((d) => [d.path, d] as const));
          let gone = false;
          for (const path of paths) {
            // Not in memory: nothing here to write, and an empty list would read
            // as "the reader removed them all" (16.0).
            if (!byPath.has(path)) continue;
            const entries = byPath.get(path)!;
            if (sidecar && !gone && stored.has(path)) {
              const ids = new Set(entries.map((e) => e.id));
              gone = entriesOf(stored.get(path)!).some((e) => !ids.has(e.id));
            }
            if (entries.length === 0) stored.delete(path);
            else {
              const identity = identityByPath.get(path) ?? stored.get(path)?.identity;
              stored.set(path, build(path, entries, identity));
            }
          }
          const kept = [...stored.values()];
          const index = sidecar ? await sidecar.externalize(kept) : kept;
          const taken = paths.filter((path) => copied.has(path));
          await writeDocs(index, taken.map((path) => `${copied.get(path)} ${path}`));
          for (const path of taken) copied.delete(path);
          // It reads every backup of the store: when an entry went, and once for what an earlier session left (58.0).
          if (sidecar && (gone || !pruned)) {
            await sidecar.prune(kept).then(
              () => (pruned = true),
              () => (pruned = false),
            );
          }
          failures = 0;
          if (writeKind && ![...dirty].some((path) => unread.has(path))) reportWriteSucceeded(file);
        })
        .catch((err) => {
          for (const path of paths) dirty.add(path);
          if (!(err instanceof HeldBackError)) {
            if (writeKind) reportWriteFailed(file, writeKind);
            failures += 1;
            scheduleFlush(Math.min(flushDelayMs * 2 ** Math.min(failures, 20), MAX_RETRY_MS));
          }
        })
        .finally(() => {
          for (const path of paths) {
            const left = flushing.get(path)! - 1;
            if (left > 0) flushing.set(path, left);
            else flushing.delete(path);
            if (!beingWritten(path)) forgetNow(path);
          }
        });
      await flushInFlight;
    },

    reset() {
      failures = 0;
      known = null;
      pruned = false;
      forgetAfterFlush.clear();
      moves.clear();
      handed.clear();
      away.clear();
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

  // The reader is back, perhaps from freeing the disk or plugging it in again: no need to wait out the pause.
  if (typeof window !== "undefined") {
    window.addEventListener("focus", () => {
      if (failures > 0 && dirty.size > 0) void store.flush();
    });
  }

  return store;
}
