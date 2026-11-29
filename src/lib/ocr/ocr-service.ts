/**
 * Local OCR as a service the rest of the app asks (14.0).
 *
 * One question: "what words are on this page, and where?" — for a page with
 * no text layer. The answer is computed at most once per page per document:
 * kept in memory while the document is open, and on disk (`ocr-store.ts`)
 * across launches, keyed by the file's content so a rename keeps it.
 *
 * Pages are read in Rust by the native engine (v31: PDFium renders, PP-OCRv6
 * reads; `ocr-native.ts`). It reads Chinese and English with one model, so
 * there is no language to choose and no second reading. Until v31 this was
 * tesseract.js in the webview, with a model set per language.
 *
 * TWO KINDS OF ASKING. A reader looking at a page, or the assistant reading
 * one, is waiting; the background sweep that reads the rest of a scan is not.
 * Both go through one queue, and a waiting request always goes ahead of the
 * sweep. One page at a time: Rust holds one engine, and a page takes a couple
 * of seconds of every core it is given.
 *
 * Nothing here decides what OCR text is worth — whether it beats vision, or
 * whether a citation that is absent from it is wrong. It reads pages.
 */
import { flushOcrStoreWrites, NATIVE_SECTION, readOcrDoc, writeOcrDoc, type StoredOcrPage } from "./ocr-store";
import { disableNativeOcr, nativeOcrAvailable, recognizeNative } from "./ocr-native";
import type { PageText, TextItemRect } from "../types";

/**
 * A page that takes longer than this is abandoned, and the engine is not used
 * again this session: a recognition that never returns keeps holding it in
 * Rust, so every later page would wait behind it (Codex on #178).
 */
const PAGE_TIMEOUT_MS = 90_000;
/** Coalesce a sweep's writes into one save every few seconds. */
const FLUSH_DELAY_MS = 4_000;
/**
 * Resolution pages are rendered at. One model reads both scripts; 300 dpi
 * keeps small Chinese print legible and costs about what 200 does, as the
 * engine scales the page for detection itself (measured on the corpus).
 */
export const OCR_DPI = 300;

let enabled = true;
/** Whether the engine loaded; null until it has answered. */
let native: boolean | null = null;

function checkEngine(): Promise<boolean> {
  return nativeOcrAvailable().then((ok) => (native = ok));
}

/** Apply the reader's preference. */
export function configureOcr(options: { enabled: boolean }): void {
  enabled = options.enabled;
  if (enabled) void checkEngine();
}

/**
 * Whether scans can be read here: the reader allows it and the engine loaded
 * (or has not answered yet). A page with no words is then waiting to be read,
 * not unreadable.
 */
export function ocrEnabled(): boolean {
  return enabled && native !== false;
}

interface DocState {
  identity?: string;
  pages: Map<number, StoredOcrPage>;
  inflight: Map<number, Promise<StoredOcrPage | null>>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  dirty: boolean;
}

const docs = new Map<string, DocState>();

function stateFor(path: string): DocState {
  let s = docs.get(path);
  if (!s) {
    s = { pages: new Map(), inflight: new Map(), flushTimer: null, dirty: false };
    docs.set(path, s);
  }
  return s;
}

/**
 * Load what was read on this file before, and return it as page text for the
 * document being opened. Call before the document is committed, so a scan
 * opens with its words already in place. What tesseract read before v31 is
 * not trusted: those pages are read again (A11).
 */
export async function restoreOcr(path: string, identity?: string): Promise<PageText[]> {
  const existing = docs.get(path);
  if (existing && existing.identity && existing.identity !== identity) {
    // Content changed at the same path (in-place reload / silent hot-reload):
    // flush dirty pages under the old identity and evict cached pages/jobs so
    // previous scan text never bleeds into or saves under `identity` (30.0).
    forgetOcr(path);
  }
  const state = stateFor(path);
  if (identity) state.identity = identity;
  if (!enabled || !identity || !(await checkEngine())) return [];
  const stored = await readOcrDoc(identity, NATIVE_SECTION);
  for (const p of stored) if (!state.pages.has(p.page)) state.pages.set(p.page, p);
  return stored.map((p) => ({ page: p.page, text: p.text, source: "ocr" as const }));
}

/** The page as already read, without reading it. */
export function cachedOcrPage(path: string, page: number): StoredOcrPage | undefined {
  return docs.get(path)?.pages.get(page);
}

export function getCachedOcrWords(docPathOrIdentity: string, page: number): TextItemRect[] {
  const byPath = docs.get(docPathOrIdentity)?.pages.get(page);
  if (byPath) return byPath.items;
  for (const state of docs.values()) {
    if (state.identity === docPathOrIdentity) {
      const hit = state.pages.get(page);
      if (hit) return hit.items;
    }
  }
  return [];
}

// ---------------------------------------------------------------- the queue

interface Job {
  path: string;
  /** Null for a read that is not a whole page: a region, a page's figures. */
  page: number | null;
  background: boolean;
  signal?: AbortSignal;
  /** When the engine took this job; null while it waits in the queue. */
  startedAt: number | null;
  run: () => Promise<void>;
  drop: () => void;
}

const queue: Job[] = [];
let busy = false;

/**
 * Who is watching the queue.
 *
 * The preview's reading line (19.0) needs to know which page is being
 * recognised and how many are still waiting — "wait for it" with no
 * indication of how long is what makes a reader think the app has stopped.
 * Notified on every change a watcher could draw: a job queued, started,
 * finished or dropped.
 */
const queueListeners = new Set<() => void>();

function notifyQueue(): void {
  for (const listener of queueListeners) listener();
}

export function subscribeOcrQueue(listener: () => void): () => void {
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
}

export interface OcrQueueState {
  /** The page of this document being recognised right now, if any. */
  current: number | null;
  /** Pages of this document waiting their turn. */
  queued: number;
}

/** What the queue is doing for one document, without reading anything. */
export function ocrQueueState(path: string): OcrQueueState {
  let current: number | null = null;
  let queued = 0;
  for (const job of queue) {
    if (job.path !== path || job.page === null) continue;
    if (job.startedAt !== null && current === null) current = job.page;
    if (job.startedAt === null) queued += 1;
  }
  return { current, queued };
}

/**
 * Drop this document's waiting jobs; the page being recognised finishes.
 *
 * Cancel means "read no more pages", which is what a reader who wants to stop
 * a scan wants. What is being read right now lands in the page and the cache
 * as usual.
 */
export function cancelQueuedOcr(path: string): number {
  let dropped = 0;
  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i]!;
    if (job.path !== path || job.startedAt !== null) continue;
    queue.splice(i, 1);
    job.drop();
    dropped += 1;
  }
  if (dropped > 0) notifyQueue();
  return dropped;
}

function pump(): void {
  while (!busy && queue.some((j) => j.startedAt === null)) {
    const waiting = queue.findIndex((j) => j.startedAt === null && !j.background);
    const index = waiting >= 0 ? waiting : queue.findIndex((j) => j.startedAt === null);
    const job = queue[index]!;
    if (job.signal?.aborted || !docs.has(job.path)) {
      queue.splice(index, 1);
      job.drop();
      continue;
    }
    busy = true;
    job.startedAt = performance.now();
    notifyQueue();
    void job.run().finally(() => {
      const at = queue.indexOf(job);
      if (at >= 0) queue.splice(at, 1);
      busy = false;
      notifyQueue();
      pump();
    });
  }
}

/** One reading, given `PAGE_TIMEOUT_MS`. */
async function withPageTimeout<T>(reading: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reading,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("OCR timed out")), PAGE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function recognize(path: string, page: number): Promise<StoredOcrPage | null> {
  if (!(await checkEngine())) return null;
  const started = performance.now();
  try {
    const read = await withPageTimeout(recognizeNative(path, page, OCR_DPI));
    return { ...read, page, ms: performance.now() - started };
  } catch (err) {
    if (err instanceof Error && err.message === "OCR timed out") {
      native = false;
      disableNativeOcr();
    }
    throw err;
  }
}

/**
 * Read one page, or return what was read already. Resolves to null when OCR
 * is off or unavailable, the document closed or the request was cancelled
 * before it started, or recognition failed — never throws.
 */
export function ocrPage(
  path: string,
  page: number,
  options: { signal?: AbortSignal; background?: boolean } = {},
): Promise<StoredOcrPage | null> {
  if (!ocrEnabled() || options.signal?.aborted) return Promise.resolve(null);
  const state = stateFor(path);
  const done = state.pages.get(page);
  if (done) return Promise.resolve(done);
  const inflight = state.inflight.get(page);
  if (inflight) {
    // A sweep job someone is now waiting on moves to the front.
    if (!options.background) {
      const queued = queue.find((j) => j.path === path && j.page === page);
      if (queued) queued.background = false;
    }
    return inflight;
  }
  const promise = new Promise<StoredOcrPage | null>((resolve) => {
    const job: Job = {
      path,
      page,
      background: !!options.background,
      signal: options.signal,
      startedAt: null,
      drop: () => resolve(null),
      run: async () => {
        let result: StoredOcrPage | null = null;
        try {
          result = await recognize(path, page);
        } catch (err) {
          if (import.meta.env.DEV) console.warn(`[ocr] page ${page}:`, err);
        }
        // The document closed, or OCR was turned off, while this page was read.
        if (result && docs.get(path) === state && enabled) {
          state.pages.set(page, result);
          scheduleFlush(path, state);
        } else {
          result = null;
        }
        resolve(result);
      },
    };
    queue.push(job);
    notifyQueue();
  }).finally(() => {
    if (state.inflight.get(page) === promise) state.inflight.delete(page);
  });
  state.inflight.set(page, promise);
  pump();
  return promise;
}

/**
 * Run another reading on the engine in its turn (v31.1): a region drawn on a
 * scan goes ahead of everything waiting, a page's figures wait behind the
 * sweep. Rejects when the document closes before its turn.
 */
export function onEngine<T>(path: string, read: () => Promise<T>, options: { background?: boolean } = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const job: Job = {
      path,
      page: null,
      background: !!options.background,
      startedAt: null,
      drop: () => reject(new Error("OCR cancelled")),
      run: () => withPageTimeout(read()).then(resolve, reject),
    };
    if (job.background) queue.push(job);
    else queue.unshift(job);
    notifyQueue();
    pump();
  });
}

function scheduleFlush(path: string, state: DocState): void {
  state.dirty = true;
  if (state.flushTimer) return;
  state.flushTimer = setTimeout(() => {
    state.flushTimer = null;
    void flushOcr(path);
  }, FLUSH_DELAY_MS);
}

/** Write this document's pages to disk now, if anything changed. */
export async function flushOcr(path: string): Promise<void> {
  const state = docs.get(path);
  if (!state || !state.identity || !state.dirty) return;
  if (state.flushTimer) {
    clearTimeout(state.flushTimer);
    state.flushTimer = null;
  }
  state.dirty = false;
  try {
    await writeOcrDoc(state.identity, NATIVE_SECTION, state.pages.values());
  } catch (err) {
    // A failed write keeps the pages dirty: the next flush tries again.
    state.dirty = true;
    if (import.meta.env.DEV) console.warn("[ocr] cache write failed", err);
  }
}

export async function flushOcrService(): Promise<void> {
  await Promise.allSettled([...docs.keys()].map((p) => flushOcr(p)));
  await flushOcrStoreWrites();
}

/** The document is closing: save what was read, drop the rest of its queue. */
export function forgetOcr(path: string): void {
  const state = docs.get(path);
  if (!state) return;
  void flushOcr(path);
  docs.delete(path);
  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i]!;
    if (job.path === path && job.startedAt === null) {
      queue.splice(i, 1);
      job.drop();
    }
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    void flushOcrService();
  });
}

/** Test seam. */
export function __resetOcrServiceForTests(): void {
  for (const s of docs.values()) if (s.flushTimer) clearTimeout(s.flushTimer);
  docs.clear();
  queue.length = 0;
  busy = false;
  enabled = true;
  native = null;
}
