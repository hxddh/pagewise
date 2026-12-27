/**
 * What the reader left on the document.
 *
 * PageWise was read-only: you read, you asked, and closing the document left
 * nothing on it. A mark is one thing — a place, the words that were there, and
 * optionally something the reader wanted to say about them. A mark with no note
 * is a highlight; a mark with one is an annotation. One type, so there is one
 * store, one layer and one list.
 *
 * Marks are anchored on page geometry, never on text. Measured on the sample
 * document, only 24% of sentence-length quotes can be located by matching page
 * text against text runs — the two come from different extraction paths and
 * disagree. A page number and a rectangle go through neither, so they survive
 * an upstream extractor change, which matters because the `pdf-inspector`
 * version is deliberately not pinned. `text` is a snapshot for the reader's
 * benefit, not an anchor.
 */
import { createAtomicStore } from "./atomic-store";
import type { PdfRect } from "./types";
import { migrateStored, type Migration } from "./store-migrate";
import { createDocumentStore } from "./document-store";
import { createPathListeners, createStoreRuntime } from "./json-store";

const STORE_PATH = "marks.json";
const KEY = "marks";
/** 2 since 12.0 — see the same note in `finding-store.ts`. */
const VERSION = 2;

const MIGRATIONS: readonly Migration[] = [
  // 1 → 2: `identity` on a document is an optional addition.
  { from: 1, migrate: (raw) => raw },
];

/** Marks kept for one document. A defence against runaway state, not a policy. */
export const MAX_MARKS_PER_DOC = 2_000;
/** Marks kept in total, across every document. */
export const MAX_MARKS_TOTAL = 20_000;
/** Longest snapshot stored, matching the selection quote cap. */
export const MAX_MARK_TEXT = 500;
/** Longest note stored. */
export const MAX_NOTE_TEXT = 2_000;
/** Coalesce a burst of edits into one write. */
const FLUSH_DELAY_MS = 400;

export type MarkColor = "yellow" | "red" | "blue" | "green";
export const MARK_COLORS: readonly MarkColor[] = ["yellow", "red", "blue", "green"];
const VALID_MARK_COLORS = new Set<string>(MARK_COLORS);

export interface Mark {
  id: string;
  /** 1-based. */
  page: number;
  /** One rect per line of the selection. Top-left origin, PDF points. */
  rects: PdfRect[];
  /** The words under the marks when it was made. Never used to locate it. */
  text: string;
  /** What the reader wanted to say. Empty for a plain highlight. */
  note: string;
  /**
   * How to draw it. Absent means "text" — marks stored by 5.0 have no kind.
   *
   * A wash over words makes them easier to find; the same wash over a figure
   * hides the figure, which is the thing the reader boxed it to see. Only the
   * drawing differs — both are located by their rectangles.
   */
  kind?: "text" | "region";
  /** Semantic highlight color; absent means default yellow (42.0). */
  color?: MarkColor;
  /**
   * Who made it (45.0): absent is the reader; "assistant" is a mark the
   * assistant left with `show`. Drawn apart, listed apart, and cleared together.
   */
  origin?: "assistant";
  createdAt: number;
  /** The file's stamp when the mark was made — see `marksAreStale`. */
  stamp: string;
  /**
   * The content the mark was drawn on (v31.4). Only a mark whose own content is the file's now takes
   * the file's new stamp when the file is merely touched: the document's identity alone says nothing
   * about marks made before its contents changed.
   */
  identity?: string;
}

/** The content identity each open document was loaded with, given to the marks drawn on it. */
const openIdentity = new Map<string, string>();
/** The stamp each open document's file has now. */
const openStamp = new Map<string, string>();

interface StoredDoc {
  path: string;
  /** Content fingerprint — see `finding-store.ts` and `file-identity.ts`. */
  identity?: string;
  marks: Mark[];
}

interface StoredMarks {
  version: number;
  docs: StoredDoc[];
}

const runtime = createStoreRuntime(() => createAtomicStore(STORE_PATH));

/**
 * Marks are the reader's own work: an unserialized read-modify-write loses
 * entries to last-write-wins, and a write that fails must not drop what the
 * reader has not saved yet. The shared store owns both.
 */
const marks = createDocumentStore<StoredDoc, Mark>(runtime, {
  file: STORE_PATH,
  writeKind: "annotations",
  key: KEY,
  version: VERSION,
  migrations: MIGRATIONS,
  flushDelayMs: FLUSH_DELAY_MS,
  maxPerDoc: MAX_MARKS_PER_DOC,
  maxTotal: MAX_MARKS_TOTAL,
  sanitize: sanitizeStoredMarks,
  entriesOf: (doc) => doc.marks,
  build: (path, entries, identity) => ({ path, marks: entries, ...(identity ? { identity } : {}) }),
  sort: sortMarks,
  onRead: (path, earlier) => {
    keepInHistory(path, earlier);
    // Same bytes, only touched or copied (the identity hashes the whole file): a mark drawn on these
    // bytes still sits where it was drawn, so it takes the file's new stamp instead of reading as stale.
    const [identity, stamp] = [openIdentity.get(path), openStamp.get(path)];
    const behind = (m: Mark) => m.identity === identity && m.stamp !== stamp;
    if (identity && stamp) restampHistory(path, behind, { stamp });
    if (identity && stamp && getMarks(path).some(behind)) {
      mutate(path, getMarks(path).map((m) => (behind(m) ? { ...m, stamp } : m)));
    } else listeners.notify(path);
  },
});

function isValidRect(value: unknown): value is PdfRect {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<PdfRect>;
  return (
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.width === "number" &&
    typeof r.height === "number" &&
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height)
  );
}

function isValidMark(value: unknown): value is Mark {
  if (!value || typeof value !== "object") return false;
  const m = value as Partial<Mark>;
  return (
    typeof m.id === "string" &&
    m.id.length > 0 &&
    typeof m.page === "number" &&
    Number.isInteger(m.page) &&
    m.page >= 1 &&
    Array.isArray(m.rects) &&
    m.rects.length > 0 &&
    m.rects.every(isValidRect) &&
    typeof m.text === "string" &&
    typeof m.note === "string" &&
    typeof m.createdAt === "number" &&
    Number.isFinite(m.createdAt) &&
    typeof m.stamp === "string" &&
    (m.kind === undefined || m.kind === "text" || m.kind === "region") &&
    (m.color === undefined || (typeof m.color === "string" && VALID_MARK_COLORS.has(m.color))) &&
    (m.origin === undefined || m.origin === "assistant")
  );
}

/**
 * Coerce arbitrary stored data into marks.
 *
 * Corrupt state must never block a document from opening. Unlike the index
 * cache, a dropped entry here is unrecoverable, so validation rejects only
 * entries that are actually unusable — a mark with no rects cannot be drawn.
 */
export function sanitizeStoredMarks(raw: unknown): StoredDoc[] {
  const outcome = migrateStored(raw, VERSION, MIGRATIONS);
  if (outcome.status !== "current" && outcome.status !== "migrated") return [];
  const parsed = outcome.value as Partial<StoredMarks>;
  if (!Array.isArray(parsed.docs)) return [];
  const out: StoredDoc[] = [];
  let total = 0;
  for (const doc of parsed.docs) {
    if (!doc || typeof doc !== "object") continue;
    const d = doc as Partial<StoredDoc>;
    if (typeof d.path !== "string" || !d.path || !Array.isArray(d.marks)) continue;
    const marks = d.marks.filter(isValidMark).slice(0, MAX_MARKS_PER_DOC);
    if (marks.length === 0) continue;
    if (total + marks.length > MAX_MARKS_TOTAL) continue;
    total += marks.length;
    out.push({
      path: d.path,
      marks,
      ...(typeof d.identity === "string" && d.identity ? { identity: d.identity } : {}),
    });
  }
  return out;
}

/**
 * Marks changed for a document — the layer and the list redraw.
 *
 * The open document's marks are served from memory, so drawing a page never
 * awaits disk; the store is the durable copy.
 */
const listeners = createPathListeners();

type MarkListener = (path: string) => void;

export function subscribeMarks(listener: MarkListener): () => void {
  return listeners.subscribe(listener);
}

/** Marks for `path`, page order then creation order. */
export function getMarks(path: string, asOf?: unknown): Mark[] {
  void asOf; // the revision a memoized caller read at (`getFindings`)
  return marks.cached(path) ?? [];
}

export function marksOnPage(path: string, page: number): Mark[] {
  return getMarks(path).filter((m) => m.page === page);
}

/** Pages carrying at least one mark, ascending. */
export function pagesWithMarks(path: string): number[] {
  const pages = new Set<number>();
  for (const mark of getMarks(path)) pages.add(mark.page);
  return [...pages].sort((a, b) => a - b);
}

/**
 * Marks made against a different version of the file than the one open.
 *
 * The index cache DISCARDS its pages when the stamp changes — they are free to
 * recompute. A mark is the reader's own work, so it is kept and flagged: the
 * rectangle may now point at the wrong place, but the snapshot still says what
 * was marked, and only the reader can judge that.
 */
export function marksAreStale(path: string, stamp: string): boolean {
  if (!stamp) return false;
  return getMarks(path).some((m) => m.stamp !== stamp);
}

function sortMarks(marks: Mark[]): Mark[] {
  return [...marks].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
}

/**
 * Load a document's marks into memory. Call once per open.
 *
 * By path, then by fingerprint: marks found under another path for a file
 * with this content were made on this file before it was renamed or moved,
 * and are re-keyed to where it is now. See `loadFindings`.
 */
export async function loadMarks(path: string, identity?: string, stamp?: string): Promise<Mark[]> {
  // Before the unsaved early return: marks drawn from here on are on this content (Codex on #203).
  if (identity) openIdentity.set(path, identity);
  else openIdentity.delete(path);
  if (stamp) openStamp.set(path, stamp);
  else openStamp.delete(path);
  // Before the unsaved early return: a file saved again before its marks are on disk is known by its new words (55.0).
  marks.identify(path, identity);
  const unsaved = marks.reopen(path);
  if (unsaved) return unsaved;
  return marks.load(path, async () => sortMarks((await marks.locate(path, identity))?.marks ?? []));
}

/** Write pending changes now (document close, app quit, before stats). */
export async function flushMarkStore(): Promise<void> {
  await marks.flush();
}

export const flushMarks = flushMarkStore;

const MAX_MARK_HISTORY = 30;
const NOTE_COALESCE_MS = 1_500;

interface MarkHistory {
  undo: Mark[][];
  redo: Mark[][];
  lastNoteEdit?: { id: string; at: number };
}

const historyByPath = new Map<string, MarkHistory>();

function cloneMarks(list: readonly Mark[]): Mark[] {
  return list.map((m) => ({ ...m, rects: m.rects.map((r) => ({ ...r })) }));
}

function getHistory(path: string): MarkHistory {
  let h = historyByPath.get(path);
  if (!h) {
    h = { undo: [], redo: [] };
    historyByPath.set(path, h);
  }
  return h;
}

function recordUndoSnapshot(path: string, prev: readonly Mark[], coalesceNoteId?: string): void {
  const h = getHistory(path);
  const now = Date.now();
  if (
    coalesceNoteId &&
    h.lastNoteEdit?.id === coalesceNoteId &&
    now - h.lastNoteEdit.at <= NOTE_COALESCE_MS &&
    h.undo.length > 0
  ) {
    h.lastNoteEdit.at = now;
    h.redo = [];
    return;
  }
  h.undo.push(cloneMarks(prev));
  if (h.undo.length > MAX_MARK_HISTORY) h.undo.shift();
  h.redo = [];
  h.lastNoteEdit = coalesceNoteId ? { id: coalesceNoteId, at: now } : undefined;
}

/**
 * Marks that came in outside Undo — read late from the store, or from a colleague's export — belong to every
 * earlier state too: undoing a highlight made before them took them all away, for good (53.0).
 */
function keepInHistory(path: string, added: readonly Mark[]): void {
  const h = historyByPath.get(path);
  if (!h || added.length === 0) return;
  for (const list of [...h.undo, ...h.redo]) list.push(...cloneMarks(added));
}

/** What a mark takes with the file's new stamp holds in every earlier state too: undoing made it read as old again (54.0). */
function restampHistory(path: string, which: (m: Mark) => boolean, to: Pick<Mark, "stamp" | "identity">): void {
  const h = historyByPath.get(path);
  if (!h) return;
  for (const list of [...h.undo, ...h.redo]) list.forEach((m, i) => which(m) && (list[i] = { ...m, ...to }));
}

function mutate(path: string, next: Mark[]): void {
  marks.replace(path, sortMarks(next));
  listeners.notify(path);
}

export function undoMarkChange(path: string): boolean {
  const h = historyByPath.get(path);
  if (!h || h.undo.length === 0) return false;
  const prev = h.undo.pop()!;
  h.redo.push(cloneMarks(getMarks(path)));
  if (h.redo.length > MAX_MARK_HISTORY) h.redo.shift();
  h.lastNoteEdit = undefined;
  mutate(path, prev);
  return true;
}

export function redoMarkChange(path: string): boolean {
  const h = historyByPath.get(path);
  if (!h || h.redo.length === 0) return false;
  const next = h.redo.pop()!;
  h.undo.push(cloneMarks(getMarks(path)));
  if (h.undo.length > MAX_MARK_HISTORY) h.undo.shift();
  h.lastNoteEdit = undefined;
  mutate(path, next);
  return true;
}

export interface NewMark {
  page: number;
  rects: PdfRect[];
  text: string;
  note?: string;
  stamp: string;
  kind?: "text" | "region";
  color?: MarkColor;
  origin?: "assistant";
}

/** Add a mark and return it, or null when the document is already at its cap. */
export function addMark(path: string, input: NewMark): Mark | null {
  return addMarks(path, [input])[0] ?? null;
}

/**
 * Add several as one step: one undo takes them all back (52.0). Those past the cap are left out. `notes`:
 * new words for marks there already, by id, in the same step (54.0).
 */
export function addMarks(path: string, inputs: readonly NewMark[], notes: ReadonlyMap<string, string> = new Map()): Mark[] {
  const existing = getMarks(path);
  const added = inputs
    .filter((input) => input.rects.length > 0)
    .slice(0, Math.max(0, MAX_MARKS_PER_DOC - existing.length))
    .map((input) => newMark(path, input));
  if (added.length === 0 && notes.size === 0) return [];
  recordUndoSnapshot(path, existing);
  const kept = existing.map((m) => (notes.has(m.id) ? { ...m, note: notes.get(m.id)!.slice(0, MAX_NOTE_TEXT) } : m));
  mutate(path, [...kept, ...added]);
  return added;
}

function newMark(path: string, input: NewMark): Mark {
  return {
    id: crypto.randomUUID(),
    page: input.page,
    rects: input.rects,
    text: input.text.slice(0, MAX_MARK_TEXT),
    note: (input.note ?? "").slice(0, MAX_NOTE_TEXT),
    createdAt: Date.now(),
    stamp: input.stamp,
    ...(openIdentity.has(path) ? { identity: openIdentity.get(path) } : {}),
    // Omitted for text marks, so a document of them stores nothing extra.
    ...(input.kind === "region" ? { kind: "region" as const } : {}),
    ...(input.color && input.color !== "yellow" && VALID_MARK_COLORS.has(input.color)
      ? { color: input.color }
      : {}),
    ...(input.origin === "assistant" ? { origin: "assistant" as const } : {}),
  };
}

/**
 * Take away every mark the assistant left on a document, in one undoable step
 * (45.0). Returns how many went; the reader's own marks stay.
 */
/** Clears the assistant's marks, all or those `which` picks; returns them, so an undo can put back exactly these. */
export function removeAssistantMarks(path: string, which: (mark: Mark) => boolean = () => true): Mark[] {
  const existing = getMarks(path);
  const removed = existing.filter((m) => m.origin === "assistant" && which(m));
  const kept = existing.filter((m) => !removed.includes(m));
  if (removed.length === 0) return [];
  recordUndoSnapshot(path, existing);
  mutate(path, kept);
  return removed;
}

/**
 * Put back marks taken away together, as one undoable step. Like `restoreMark`,
 * it leaves every change made since alone, and skips a mark already back.
 */
export function restoreMarks(path: string, toRestore: readonly Mark[]): void {
  if (marks.cached(path) === null) return;
  const existing = getMarks(path);
  const have = new Set(existing.map((m) => m.id));
  const back = toRestore.filter((m) => !have.has(m.id)).slice(0, Math.max(0, MAX_MARKS_PER_DOC - existing.length));
  if (back.length === 0) return;
  recordUndoSnapshot(path, existing);
  mutate(path, [...existing, ...back]);
}

export function setMarkColor(path: string, id: string, color: MarkColor): void {
  if (!VALID_MARK_COLORS.has(color)) return;
  const existing = getMarks(path);
  const stored = color === "yellow" ? undefined : color;
  let changed = false;
  const next = existing.map((m) => {
    if (m.id !== id || m.color === stored) return m;
    changed = true;
    if (!stored) {
      const { color: _dropped, ...rest } = m;
      return rest;
    }
    return { ...m, color: stored };
  });
  if (changed) {
    recordUndoSnapshot(path, existing);
    mutate(path, next);
  }
}

export function setMarkNote(path: string, id: string, note: string): void {
  const existing = getMarks(path);
  const trimmed = note.slice(0, MAX_NOTE_TEXT);
  let changed = false;
  const next = existing.map((m) => {
    if (m.id !== id || m.note === trimmed) return m;
    changed = true;
    return { ...m, note: trimmed };
  });
  if (changed) {
    recordUndoSnapshot(path, existing, id);
    mutate(path, next);
  }
}

export function removeMark(path: string, id: string): void {
  const existing = getMarks(path);
  const next = existing.filter((m) => m.id !== id);
  if (next.length !== existing.length) {
    recordUndoSnapshot(path, existing);
    mutate(path, next);
  }
}

const RESTORED_KEY = "restoredEvidence";
const MAX_RESTORED = 1_000;

/**
 * Whether an exported PDF had its evidence restored before (v32), keyed by its content and path: kept in
 * the marks file, so a record the reader emptied on purpose stays empty across restarts (Codex on #208).
 */
export async function evidenceRestored(identity: string): Promise<boolean> {
  return runtime.withStoreLock(async () => {
    const list = await (await runtime.store()).get<unknown>(RESTORED_KEY);
    return Array.isArray(list) && list.includes(identity);
  });
}

/**
 * Record a restore as done — only once the restored marks are on disk: the marks are written on a
 * debounce, the marker would not be, and a crash between the two would leave an empty record and the
 * export's paint hidden (Codex on #208). Returns whether the marker was saved.
 */
export async function noteEvidenceRestored(identity: string, path: string): Promise<boolean> {
  await marks.flush().catch(() => {});
  const stored = await marks.documents().catch(() => []);
  if (!stored.some((d) => d.path === path && d.marks.length > 0)) return false;
  return noteRestored(identity);
}

async function noteRestored(identity: string): Promise<boolean> {
  return runtime.withStoreLock(async () => {
    const s = await runtime.store();
    const list = await s.get<unknown>(RESTORED_KEY);
    const known = Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
    if (known.includes(identity)) return true;
    await s.set(RESTORED_KEY, [...known, identity].slice(-MAX_RESTORED));
    await s.save();
    return true;
  });
}

/** Whether this document's marks are in memory (loaded, or edited since). */
export function marksLoaded(path: string): boolean {
  return marks.cached(path) !== null;
}

/** Whether they are all in memory, the stored ones included (53.0). */
export function marksComplete(path: string): boolean {
  return marks.complete(path);
}

/**
 * Bring marks back in one write, outside Undo: the reader's own work restored from an exported
 * "PDF with evidence" (v32), not an edit they made here.
 */
/** These marks still sit where they were drawn, though the file has changed around them: they take its stamp (52.0). */
export function confirmMarks(path: string, ids: ReadonlySet<string>, stamp: string): void {
  const identity = openIdentity.get(path);
  const moved = (m: Mark) => ids.has(m.id) && m.stamp !== stamp;
  if (!stamp || !getMarks(path).some(moved)) return;
  const to = { stamp, ...(identity ? { identity } : {}) };
  restampHistory(path, moved, to);
  mutate(path, getMarks(path).map((m) => (moved(m) ? { ...m, ...to } : m)));
}

export function importMarks(path: string, inputs: NewMark[]): number {
  const existing = getMarks(path);
  const usable = inputs.filter((m) => m.rects.length > 0);
  // All or nothing: a partial restore would read as complete, and the next export would drop the rest (Codex on #208).
  if (existing.length + usable.length > MAX_MARKS_PER_DOC) return 0;
  const now = Date.now();
  const added: Mark[] = usable
    .map((m, i) => ({
      id: crypto.randomUUID(),
      page: m.page,
      rects: m.rects,
      text: m.text.slice(0, MAX_MARK_TEXT),
      note: (m.note ?? "").slice(0, MAX_NOTE_TEXT),
      createdAt: now + i,
      stamp: m.stamp,
      ...(openIdentity.has(path) ? { identity: openIdentity.get(path) } : {}),
      ...(m.kind === "region" ? { kind: "region" as const } : {}),
      ...(m.origin ? { origin: m.origin } : {}),
      ...(m.color ? { color: m.color } : {}),
    }));
  keepInHistory(path, added);
  if (added.length > 0) mutate(path, [...existing, ...added]);
  return added.length;
}

/** Put back the one mark a deletion took, leaving every later change as it is (the toast's Undo, v31.4). */
export function restoreMark(path: string, mark: Mark): void {
  // Its document closed since: the stored marks are not in memory, and writing this one would replace them.
  if (marks.cached(path) === null) return;
  const existing = getMarks(path);
  if (existing.some((m) => m.id === mark.id) || existing.length >= MAX_MARKS_PER_DOC) return;
  recordUndoSnapshot(path, existing);
  mutate(path, [...existing, mark]);
}

/**
 * Drop a closed document's in-memory copy. While it has changes a write has not
 * yet stored — the last one failed — the copy stays until one does: it is the
 * only copy of them (16.0).
 */
export function forgetMarks(path: string): void {
  historyByPath.delete(path);
  marks.forget(path);
}

// Closing the window with edits still buffered would throw away the reader's
// own work. The unload handler cannot await, which is why the debounce is short.
if (typeof window !== "undefined") {
  const flushOnExit = () => {
    void flushMarkStore();
  };
  window.addEventListener("beforeunload", flushOnExit);
  window.addEventListener("pagehide", flushOnExit);
}

export function __resetMarkStoreForTests(): void {
  historyByPath.clear();
  openIdentity.clear();
  openStamp.clear();
  marks.reset();
  listeners.clear();
}
