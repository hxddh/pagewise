import { cappedOutputScale, MAX_AREA_PIXELS, type PageArea } from "./canvas-cap";
import type { PDFPageProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { docCache } from "./doc-cache";
import { noteSpans } from "./letter-places";
import { coerceInvokeBytes, invokeBytes, invokeCmd } from "./invoke-cmd";
import {
  getPdfJs,
  getSharedPdfWorker,
  pdfCMapUrl,
  pdfStandardFontUrl,
  type PDFDocumentProxy, pdfWasmUrl, pdfIccUrl } from "./pdf-loader";
import type { PreviewQuality } from "./types";
import type { ZoomMode } from "./zoom";
import type { DocumentModel, PdfRect, RegionText, TextItemRect } from "./types";
import { raceWithAbort, throwIfAborted, withDeadline } from "./abort-utils";
import { isTauriRuntime } from "./runtime";
import { insertionIndex, type RenderPriority } from "./render-queue-order";
import { createRenderIdleGate } from "./render-idle";
import { normalizeLabels } from "./page-labels";
import {
  MAX_ANNOTATIONS,
  readableAnnotations,
  type DocAnnotation,
} from "./pdf-annotations";
import { countEvent, setGauge } from "./perf-counters";

const MAX_CACHE_BYTES = 128 * 1024 * 1024;
/**
 * The largest bitmap the page cache keeps (v47 review §2.9). One over a quarter
 * of the cache would push out most of the other pages to make room, and one over
 * the whole cache was stored and evicted at once, taking every other page with it.
 * A larger raster is kept as a smaller copy when that copy still has at least a
 * device pixel per CSS pixel (crisp oversamples by 1.25, so it usually does),
 * and not kept at all when it would not: see `cacheableRaster`.
 */
export const MAX_CACHED_BITMAP_BYTES = MAX_CACHE_BYTES / 4;
const RASTER_TEXT_THRESHOLD = 48;
const WIDTH_QUANTUM = 32;
const MAX_OUTPUT_SCALE = 2.5;

const QUALITY_RANK: Record<PreviewQuality, number> = {
  performance: 0,
  auto: 1,
  crisp: 2,
};

const MAX_PDF_DOC_CACHE = 2;
const MAX_PDF_BYTES_CACHE = 2;
const MAX_PDF_BYTES_CACHE_BYTES = 128 * 1024 * 1024;

const pdfDocCache = new Map<string, PDFDocumentProxy>();
const pdfBytesCache = new Map<string, Uint8Array>();
const pdfBytesCacheOrder: string[] = [];
let pdfBytesTotal = 0;
const inFlightDocs = new Map<string, Promise<PDFDocumentProxy>>();
let renderEpoch = 0;
let pageCacheBytes = 0;
const pathEpochs = new Map<string, number>();
const pathResetWaiters = new Map<string, Set<() => void>>();
/** Path the UI is currently viewing. */
let pdfActivePath: string | null = null;
/** Path currently being staged by `loadDocument` before `PreviewPane` mounts. */
let stagedPdfPath: string | null = null;

function getPathEpoch(path: string): number {
  return pathEpochs.get(path) ?? 0;
}

function bumpPathEpoch(path: string): void {
  pathEpochs.set(path, getPathEpoch(path) + 1);
  const waiters = pathResetWaiters.get(path);
  if (waiters) {
    for (const onReset of [...waiters]) onReset();
    waiters.clear();
  }
}

/**
 * The snapshot pdf.js reads for each path (v31 R-08): the one being staged
 * during an open or a reload — the document on screen still has the old
 * stamp then, and the outline, labels and page size must come from the new
 * file (Codex on #181) — and the restored one after a reload that failed.
 * Without a pin, the stamp of the document on screen.
 */
const pinnedStamps = new Map<string, string>();

/** The stamp each cached document was read at (v47 review §2.6). */
const loadedStamps = new Map<string, string | undefined>();

function snapshotStampFor(path: string): string | undefined {
  return pinnedStamps.get(path) ?? docCache.get(path)?.stamp;
}

export function pinPdfSnapshot(path: string, stamp: string | undefined): void {
  const before = snapshotStampFor(path);
  if (stamp) pinnedStamps.set(path, stamp);
  else pinnedStamps.delete(path);
  const after = snapshotStampFor(path);
  if (before === after) return;
  // A document read at the old snapshot must not outlive the pin (v47 review
  // §2.6). During a silent reload a queued render, the idle pre-render or a
  // measure can reopen the file between `clearPdfCache` and this pin, while
  // Rust still holds the old snapshot: that document was cached, and the canvas,
  // outline, labels and page sizes came from the old file from then on.
  const cachedAtOther = pdfDocCache.has(path) && loadedStamps.get(path) !== after;
  if (cachedAtOther || inFlightDocs.has(path)) {
    const active = pdfActivePath;
    evictPdfPath(path);
    cancelPathRenders(path);
    if (active === path) pdfActivePath = active;
  }
}

/** Mark `nextPath` as staging so `A → B` scope teardown of `A` preserves `B`. */
export function preparePdfSwitch(nextPath: string | null): void {
  stagedPdfPath = nextPath;
}

export function setActivePdfPath(path: string | null): void {
  pdfActivePath = path;
  if (path && stagedPdfPath === path) stagedPdfPath = null;
  if (path && pdfDocCache.has(path)) clearPdfBytesCache(path);
}

export function clearPdfBytesCache(onlyPath?: string): void {
  if (onlyPath !== undefined) {
    const prev = pdfBytesCache.get(onlyPath);
    if (prev) {
      pdfBytesTotal = Math.max(0, pdfBytesTotal - prev.byteLength);
      pdfBytesCache.delete(onlyPath);
    }
    const idx = pdfBytesCacheOrder.indexOf(onlyPath);
    if (idx >= 0) pdfBytesCacheOrder.splice(idx, 1);
    return;
  }
  pdfBytesCache.clear();
  pdfBytesCacheOrder.length = 0;
  pdfBytesTotal = 0;
}

function storePdfBytesCache(path: string, data: Uint8Array): void {
  clearPdfBytesCache(path);
  if (data.byteLength > MAX_PDF_BYTES_CACHE_BYTES) return;
  pdfBytesCache.set(path, data);
  pdfBytesTotal += data.byteLength;
  pdfBytesCacheOrder.push(path);
  while (
    pdfBytesCacheOrder.length > MAX_PDF_BYTES_CACHE ||
    pdfBytesTotal > MAX_PDF_BYTES_CACHE_BYTES
  ) {
    const evict = pdfBytesCacheOrder.shift();
    if (!evict) break;
    const removed = pdfBytesCache.get(evict);
    if (removed) {
      pdfBytesTotal = Math.max(0, pdfBytesTotal - removed.byteLength);
      pdfBytesCache.delete(evict);
    }
  }
}

function touchPdfBytesCache(path: string): void {
  const idx = pdfBytesCacheOrder.indexOf(path);
  if (idx >= 0) {
    pdfBytesCacheOrder.splice(idx, 1);
    pdfBytesCacheOrder.push(path);
  }
}

function shouldCommitPdfLoad(path: string, epochAtStart: number): boolean {
  return epochAtStart === getPathEpoch(path);
}

export class StalePdfLoadError extends Error {
  constructor(path: string) {
    super(`PDF load superseded: ${path}`);
    this.name = "StalePdfLoadError";
  }
}

/** Bumped on doc switch — stale IPC byte reads are discarded on the JS side. */
let fileReadGen = 0;

function bumpFileReadGeneration(): void {
  const prevGen = fileReadGen;
  fileReadGen += 1;
  if (isTauriRuntime()) {
    void invoke("cancel_file_read_cmd", { minGen: prevGen + 1 }).catch(() => {});
  }
}

// "thumb" is a dedicated lower-priority lane for sidebar thumbnails. Unlike
// "low", it is NOT purged by page navigation/zoom/resize, so a thumbnail render
// that is in-flight during a page turn still completes instead of silently
// cancelling and leaving the thumbnail permanently blank.

type RenderIntent = "display" | "print";

interface QueueItem {
  priority: RenderPriority;
  epoch: number;
  /** The document it paints, and that document's epoch when it was queued (v47 review §2.6). */
  path?: string;
  pathEpoch?: number;
  run: () => Promise<void>;
  cancel: () => void;
}

interface PageRenderSnapshot {
  pixelWidth: number;
  pixelHeight: number;
  cssWidth: number;
  cssHeight: number;
  bitmap: ImageBitmap;
  bytes: number;
}

interface PaintResult {
  cssWidth: number;
  cssHeight: number;
  /** Device pixels per CSS pixel the page was painted at, after the canvas cap. */
  outputScale?: number;
  cancel: () => void;
  cancelled?: boolean;
}

const pageCache = new Map<string, PageRenderSnapshot>();
/**
 * TextContent per page (scale-independent), LRU-bounded: dense pages run
 * 100KB+ each, so an unbounded cache browsing a large document accumulates
 * tens of MB for pages long scrolled past.
 */
const textLayerCache = new Map<string, TextContent>();
const MAX_TEXT_LAYER_CACHE = 40;
const geometryCache = new Map<string, PageGeometry>();
const MAX_GEOMETRY_CACHE = 500;

/**
 * Above this page count, a document's annotations are not collected.
 *
 * One `getAnnotations` round trip per page, paid on every open. Rust bounds the
 * positions pass the same way and for the same reason; the number matches it so
 * the two features are limited together rather than surprising separately.
 */
const ANNOTATION_PAGE_LIMIT = 400;

function setTextLayerCache(key: string, value: TextContent): void {
  textLayerCache.delete(key);
  textLayerCache.set(key, value);
  while (textLayerCache.size > MAX_TEXT_LAYER_CACHE) {
    const oldest = textLayerCache.keys().next().value;
    if (oldest === undefined) break;
    textLayerCache.delete(oldest);
  }
}

function getTextLayerCache(key: string): TextContent | undefined {
  const value = textLayerCache.get(key);
  if (value !== undefined) {
    // Refresh insertion order so the Map doubles as a real LRU.
    textLayerCache.delete(key);
    textLayerCache.set(key, value);
  }
  return value;
}

const renderQueue: QueueItem[] = [];
let queueRunning = false;

/** In-flight paint operations — cancelled on clearPdfCache. */
const activePaints = new Set<{ cancel: () => void; path?: string }>();
/** Paints finished, of any page of any document: what a deferred background scan waits on (46.0). */
let paintsFinished = 0;
/**
 * Documents opened by range (46.0), with `paintsFinished` when each opened:
 * their background scans wait for a page painted after that.
 */
const rangeLoaded = new Map<string, number>();

/**
 * Wait until a page has been painted since `since` and nothing is painting, or
 * `maxMs` has passed (46.0). A document read by range has none of its pages
 * yet: a scan that opens every page asks for a range per page, and would queue
 * ahead of what the reader is waiting to see.
 */
async function afterFirstPaint(since: number, maxMs = 5_000): Promise<void> {
  const until = performance.now() + maxMs;
  while (performance.now() < until && (paintsFinished === since || activePaints.size > 0)) {
    await new Promise<void>((r) => setTimeout(r, 50));
  }
}

/**
 * Releasing what pdf.js holds for pages nobody shows (v47 review §2.8).
 *
 * A display render keeps its page's operator list and decoded images, on this
 * side and in the worker, until `page.cleanup()` — pdf.js does not set its own
 * pending cleanup for that intent, and its viewer calls cleanup as a page leaves
 * its buffer (`PDFPageViewBuffer`). Here a page is held by each slot that shows
 * it (`retainPdfPage`, mounted within the overscan window) and by each render of
 * it under way; when the last hold goes, the page is cleaned up. What the reader
 * sees again comes back from the bitmap cache, or is drawn anew from the file.
 */
const pageHolds = new Map<string, number>();
/** Renders under way per page proxy, of any kind: cleanup never runs under one. */
const pageRendersInFlight = new WeakMap<PDFPageProxy, number>();
/** Pages painted for display whose resources pdf.js still holds: the gauge the perf probe reads. */
const livePages = new Set<string>();
const pageHoldKey = (path: string, page: number) => `${path}|${page}`;

function publishLivePages(): void {
  setGauge("livePages", livePages.size);
}

function beginPageRender(page: PDFPageProxy): void {
  pageRendersInFlight.set(page, (pageRendersInFlight.get(page) ?? 0) + 1);
}

function endPageRender(page: PDFPageProxy): void {
  const n = (pageRendersInFlight.get(page) ?? 1) - 1;
  if (n > 0) pageRendersInFlight.set(page, n);
  else pageRendersInFlight.delete(page);
}

function holdPage(path: string, page: number): void {
  const key = pageHoldKey(path, page);
  pageHolds.set(key, (pageHolds.get(key) ?? 0) + 1);
}

function unholdPage(path: string, page: number): void {
  const key = pageHoldKey(path, page);
  const n = (pageHolds.get(key) ?? 1) - 1;
  if (n > 0) {
    pageHolds.set(key, n);
    return;
  }
  pageHolds.delete(key);
  cleanupPageIfUnheld(path, page);
}

/** Free what pdf.js holds for a page no slot shows and no render is drawing. */
function cleanupPageIfUnheld(path: string, pageNumber: number): void {
  const key = pageHoldKey(path, pageNumber);
  const doc = pdfDocCache.get(path);
  if (!doc || !livePages.has(key) || pageHolds.has(key)) return;
  void doc.getPage(pageNumber).then(
    (page) => {
      if (pageHolds.has(key) || pdfDocCache.get(path) !== doc || pageRendersInFlight.has(page)) return;
      if (page.cleanup?.()) {
        livePages.delete(key);
        countEvent("pageCleanup");
        publishLivePages();
      }
    },
    () => {},
  );
}

/**
 * Hold a page while a slot shows it; the returned function lets go, and the
 * page is cleaned up once nothing else holds it (v47 review §2.8).
 */
export function retainPdfPage(path: string, page: number): () => void {
  holdPage(path, page);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    unholdPage(path, page);
  };
}

/** A display render holds its page until it is drawn. */
function retainPdfPageWhile(path: string, page: number): void {
  holdPage(path, page);
  const key = pageHoldKey(path, page);
  if (!livePages.has(key)) {
    livePages.add(key);
    countEvent("pagePainted");
    publishLivePages();
  }
}

function releasePdfPageAfterRender(path: string, page: number): void {
  unholdPage(path, page);
}

/** Active render tasks keyed by canvas element (for cancellation). */
const activeRenderTasks = new WeakMap<HTMLCanvasElement, RenderTask>();
/**
 * What was last put on each canvas (v47 review §2.7): a paint that finishes
 * after something newer — a cached bitmap, another paint — reached the same
 * canvas must not copy its older raster over it.
 */
const canvasGenerations = new WeakMap<HTMLCanvasElement, number>();

function nextCanvasGeneration(canvas: HTMLCanvasElement): number {
  const gen = (canvasGenerations.get(canvas) ?? 0) + 1;
  canvasGenerations.set(canvas, gen);
  return gen;
}

export function quantizeWidth(width: number): number {
  return Math.max(WIDTH_QUANTUM, Math.round(width / WIDTH_QUANTUM) * WIDTH_QUANTUM);
}

/**
 * The cache key for one page's raster, at one scale.
 *
 * A fit-width key names the three things that decide what the bitmap looks
 * like: the container width it was fitted into, the reserved margin, and the
 * scale that came out. Until 20.0 it named only the first, which was wrong the
 * moment the resolved scale changed while the container width did not — a
 * landscape page measured mid-document, or the margin column opening (the page
 * narrows, fit-width zooms out, the container stays the same). The stale
 * bitmap was then painted back at its own inline pixel width (`applySnapshot`
 * writes the size it was rendered at) and the slot's `overflow: hidden` cut
 * off whatever no longer fitted.
 *
 * The scale is quantized in the same 32px steps the width is (one step ≈ the
 * change a 32px width step makes to a ~1000px page), so a window resize still
 * re-renders about as often as it always did, while any change that moves the
 * page by a step or more — a column toggle is ~20% — misses the cache and
 * re-renders at the right scale.
 *
 * A fixed zoom needs only the scale: it is the scale, and the reserve does not
 * enter the arithmetic.
 */
export function buildScaleKey(
  zoom: ZoomMode,
  containerWidth: number,
  resolvedScale: number,
  reservedWidth = 0,
): string {
  if (typeof zoom === "number") return `fixed:${resolvedScale.toFixed(4)}`;
  const qWidth = quantizeWidth(containerWidth);
  const qScale = quantizeWidth(resolvedScale * 1000);
  const qReserve = Math.round(reservedWidth);
  const tag = zoom === "fit-width" ? "fit" : zoom;
  return `${tag}:${qWidth}:${qScale}:${qReserve}`;
}

function cacheKey(
  path: string,
  page: number,
  scaleKey: string,
  quality: PreviewQuality,
): string {
  return `${path}|${page}|${scaleKey}|${quality}|${getOutputScale(quality)}`;
}

export function qualityMultiplier(quality: PreviewQuality): number {
  switch (quality) {
    case "crisp":
      return 1.25;
    case "performance":
      return 1;
    default:
      return 1.15;
  }
}

export function effectiveDevicePixelRatio(): number {
  if (typeof window === "undefined") return 1;
  const reported = window.devicePixelRatio || 1;
  return Math.min(2, Math.max(1, reported));
}

const dprListeners = new Set<() => void>();
let stopWatchingDpr: (() => void) | null = null;

/**
 * Watch for the window moving to a screen of another pixel density: a
 * `resolution` query that matches only the current ratio, asked again each time
 * it stops matching (the pattern MDN gives for `devicePixelRatio`).
 */
function watchDevicePixelRatio(): void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  const onChange = () => {
    stopWatchingDpr?.();
    stopWatchingDpr = null;
    if (dprListeners.size > 0) watchDevicePixelRatio();
    for (const fn of [...dprListeners]) fn();
  };
  query.addEventListener?.("change", onChange);
  stopWatchingDpr = () => query.removeEventListener?.("change", onChange);
}

/**
 * Called when the device pixel ratio changes (v47 review §3.3-3): a window
 * dragged from a 1× screen to a 2× one kept its mounted pages at the old
 * resolution, blurred, until something else made them paint again.
 */
export function onDevicePixelRatioChange(fn: () => void): () => void {
  dprListeners.add(fn);
  if (!stopWatchingDpr) watchDevicePixelRatio();
  return () => {
    dprListeners.delete(fn);
    if (dprListeners.size === 0) {
      stopWatchingDpr?.();
      stopWatchingDpr = null;
    }
  };
}

export function effectiveRenderQuality(
  userQuality: PreviewQuality,
  rasterHeavy: boolean,
): PreviewQuality {
  if (rasterHeavy) return "performance";
  return userQuality;
}

export function getOutputScale(quality: PreviewQuality = "crisp"): number {
  const raw = effectiveDevicePixelRatio() * qualityMultiplier(quality);
  return Math.min(MAX_OUTPUT_SCALE, raw);
}

export function isRasterHeavyPage(textLength: number): boolean {
  return textLength < RASTER_TEXT_THRESHOLD;
}

/**
 * Split a page-cache key back into its parts.
 *
 * From the right: the last four fields have a known shape, the path does not.
 * Exported for the test that pins this — a pipe in a filename is legal on Linux
 * and macOS, and parsing from the left made every lookup for such a document
 * miss.
 */
export function parsePageCacheKey(
  key: string,
): { path: string; page: string; scaleKey: string; quality: string; dpr: string } | null {
  const parts = key.split("|");
  if (parts.length < 5) return null;
  const [page, scaleKey, quality, dpr] = parts.slice(-4);
  return {
    path: parts.slice(0, -4).join("|"),
    page: page!,
    scaleKey: scaleKey!,
    quality: quality!,
    dpr: dpr!,
  };
}

function findCachedPageKey(
  path: string,
  page: number,
  scaleKey: string,
  minQuality: PreviewQuality,
): string | undefined {
  const minRank = QUALITY_RANK[minQuality];
  let bestKey: string | undefined;
  let bestRank = -1;

  for (const key of pageCache.keys()) {
    // Parsed from the right. A cache key is `path|page|scale|quality|dpr`, and
    // a path may itself contain a pipe — on Linux and macOS that is a legal
    // filename character. Splitting from the left shifted every field along,
    // so `parts[0]` was a fragment of the path, no comparison ever matched,
    // and a document with a pipe in its name re-rendered every page on every
    // scroll with the cache sitting right there.
    const parsed = parsePageCacheKey(key);
    if (!parsed) continue;
    if (parsed.path !== path || parsed.page !== String(page) || parsed.scaleKey !== scaleKey) {
      continue;
    }
    const q = parsed.quality as PreviewQuality;
    // Honor the outputScale part: a cached bitmap was rendered for a specific
    // device pixel ratio, so a DPR change must not reuse a stale-DPR bitmap.
    if (parsed.dpr !== String(getOutputScale(q))) continue;
    const rank = QUALITY_RANK[q] ?? 0;
    if (rank >= minRank && rank > bestRank) {
      bestRank = rank;
      bestKey = key;
    }
  }
  return bestKey;
}

function purgeLowPriorityQueue(): void {
  for (let i = renderQueue.length - 1; i >= 0; i--) {
    const item = renderQueue[i]!;
    if (item.priority === "low") {
      renderQueue.splice(i, 1);
      item.cancel();
    }
  }
}

function getCachedPage(key: string): PageRenderSnapshot | undefined {
  const snap = pageCache.get(key);
  if (snap) {
    pageCache.delete(key);
    pageCache.set(key, snap);
  }
  return snap;
}

function evictPageCache(): void {
  while (pageCacheBytes > MAX_CACHE_BYTES && pageCache.size > 0) {
    const key = pageCache.keys().next().value;
    if (!key) break;
    const snap = pageCache.get(key);
    if (snap) {
      pageCacheBytes -= snap.bytes;
      snap.bitmap.close();
    }
    pageCache.delete(key);
  }
}

function storePageCache(key: string, snap: PageRenderSnapshot): void {
  if (snap.bytes > MAX_CACHED_BITMAP_BYTES) {
    // Painted, not kept (v47 review §2.9): see MAX_CACHED_BITMAP_BYTES.
    snap.bitmap.close();
    return;
  }
  const prev = pageCache.get(key);
  if (prev) {
    pageCacheBytes -= prev.bytes;
    prev.bitmap.close();
  }
  pageCache.set(key, snap);
  pageCacheBytes += snap.bytes;
  evictPageCache();
}

/**
 * The reader's own renders hold this gate; OCR and vision wait on it.
 *
 * See `render-idle.ts`: a detached paint is the same document and the same
 * main thread, so a page being recognised used to compete with the page being
 * read. The gate makes that one-directional — the raster never waits on OCR.
 */
const displayGate = createRenderIdleGate();

function enqueueRender(priority: RenderPriority, run: () => Promise<void>, path?: string): Promise<void> {
  const epoch = renderEpoch;
  const pathEpoch = path !== undefined ? getPathEpoch(path) : undefined;
  // Only what the reader is waiting for holds the gate. Thumbnails are
  // detached work too: nobody is waiting on a thumbnail to read a page.
  if (priority === "high") displayGate.hold();
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (priority === "high") displayGate.release();
      fn();
    };
    const item: QueueItem = {
      priority,
      epoch,
      ...(path !== undefined ? { path, pathEpoch } : {}),
      run: async () => {
        if (settled) return;
        if (item.epoch !== renderEpoch || (path !== undefined && pathEpoch !== getPathEpoch(path))) {
          settle(resolve);
          return;
        }
        try {
          await run();
          settle(resolve);
        } catch (e) {
          settle(() => reject(e));
        }
      },
      cancel: () => {
        settle(resolve);
      },
    };

    if (priority === "high") purgeLowPriorityQueue();
    // Ordering lives in ./render-queue-order, where it can be asserted without
    // a PDF: the two branches this replaced disagreed about where a new high
    // request goes, and which one you got depended on whether a thumbnail
    // happened to be queued.
    renderQueue.splice(insertionIndex(renderQueue, priority), 0, item);

    void drainQueue();
  });
}

/** Drop the queued renders of one document and stop the ones painting it (v47 review §2.6). */
function cancelPathRenders(path: string): void {
  for (let i = renderQueue.length - 1; i >= 0; i--) {
    const item = renderQueue[i]!;
    if (item.path === path) {
      renderQueue.splice(i, 1);
      item.cancel();
    }
  }
  for (const paint of activePaints) {
    if (paint.path === path) paint.cancel();
  }
}

async function drainQueue(): Promise<void> {
  if (queueRunning) return;
  queueRunning = true;
  try {
    while (renderQueue.length > 0) {
      const item = renderQueue.shift()!;
      await item.run();
    }
  } finally {
    queueRunning = false;
    if (renderQueue.length > 0) void drainQueue();
  }
}


/**
 * Parse a document once. Everything downstream reads the returned model — text,
 * outline, links and figure boxes — so a PDF is interpreted in exactly one
 * place.
 *
 * There is no cancellation: the extractor offers no cancel token, so an
 * in-flight parse always runs to completion. A superseded load is discarded by
 * the caller instead, which is what `AbortSignal` means here.
 */
/** How long reading a file's structure and text may take: a 1,000-page book takes seconds. */
export const OPEN_DEADLINE_MS = 180_000;

export async function openDocument(
  path: string,
  signal?: AbortSignal,
): Promise<DocumentModel> {
  // A file the extractor cannot finish (pathological structure, a parser stuck in a loop) is given up on (38.0).
  const run = withDeadline(invokeCmd<DocumentModel>("open_document_cmd", { path }), OPEN_DEADLINE_MS, "open-timeout");
  if (!signal) return run;
  throwIfAborted(signal);
  return raceWithAbort(run, signal);
}

/**
 * What a granted file is, by its first bytes, after its size has been checked
 * (24.0). Rejects with a coded message (`open-error.ts`) for a file too large
 * to open or of a type the webview cannot show.
 */
export async function documentKind(path: string): Promise<"pdf" | "image"> {
  return invokeCmd<"pdf" | "image">("document_kind_cmd", { path });
}

/**
 * Read the text under a selection rectangle.
 *
 * `rect` is in PDF points with a **top-left** origin — which is exactly what a
 * pdf.js viewport rectangle already is, so a selection needs no conversion.
 */
export async function extractRegion(
  path: string,
  page: number,
  rect: PdfRect,
): Promise<RegionText> {
  const doc = docCache.get(path);
  if (doc?.viewerTextPages?.includes(page)) {
    const { viewerRegion } = await import("./viewer-text");
    return { text: await viewerRegion(path, page, rect), table: null };
  }
  const expectedStamp = doc?.stamp;
  return invokeCmd<RegionText>("extract_region_cmd", {
    path,
    page,
    rect,
    ...(expectedStamp ? { expectedStamp } : {}),
  });
}

/**
 * Every text run on one page, with its position in PDF points (bottom-left
 * origin). Fetched per page: a long document holds tens of thousands of runs.
 */
export async function pageTextItems(
  path: string,
  page: number,
): Promise<TextItemRect[]> {
  const doc = docCache.get(path);
  // A page whose fonts the extractor cannot read has the viewer's runs, or none and is read by OCR (58.0).
  if (doc?.viewerTextPages?.includes(page)) {
    const { viewerText } = await import("./viewer-text");
    return (await viewerText(path, page))?.items ?? [];
  }
  const expectedStamp = doc?.stamp;
  return invokeCmd<TextItemRect[]>("page_text_items_cmd", {
    path,
    page,
    ...(expectedStamp ? { expectedStamp } : {}),
  });
}

/**
 * Memory guards for scans (42.x), in place of pdf.js's defaults of "no limit"
 * and "probe the canvas until it fails".
 *
 * `canvasMaxAreaInBytes`: an image larger than this (as RGBA) is downsampled by
 * a power of two while it is decoded in the worker. 256 MiB is 64 megapixels —
 * an A4 page at ~800 dpi — far past what the reader or OCR (300 dpi) shows, and
 * a 1,200 dpi poster scan no longer decodes at full size to be drawn at 1,000px.
 * Setting it also skips pdf.js's trial-and-error OffscreenCanvas probe. (The
 * worker shifts it right by two as an int32, so it must stay below 2^31.)
 *
 * `maxImageSize`: an image above 2^28 pixels (≥ 768 MiB decoded as RGB) is not
 * drawn at all. That is a decompression-bomb guard, not a quality setting: an
 * image that size takes the webview down with it rather than rendering.
 */
const PDF_CANVAS_MAX_AREA_BYTES = 2 ** 28;
const PDF_MAX_IMAGE_PIXELS = 2 ** 28;

/**
 * Whole, or by range (46.0).
 *
 * A file under `RANGE_READ_MIN_BYTES` is handed over whole, as it was from
 * 42.x: one buffer keeps the byte cache, stamp pinning and stale-load epochs
 * simple, and its transfer is a small share of the open.
 *
 * A larger one is read by range. 42.x weighed streaming it front to back and
 * found nothing to gain: pdf.js cannot parse a page before it has read the
 * cross-reference table, which in a PDF that is not linearized (almost all of
 * them) is at the END of the file. Ranges are the random-access path that note
 * said would be needed: pdf.js asks for the trailer, the table and what page 1
 * needs, `read_file_range` answers from the same snapshot Rust already holds,
 * and the rest crosses only as pages are drawn. Measured on a 200 MB scan in
 * the perf probe (`bigfile`).
 */
function pdfDocumentInit(data: Uint8Array | null) {
  return {
    ...(data ? { data } : {}),
    useSystemFonts: true,
    disableRange: data !== null,
    disableStream: true,
    disableAutoFetch: true,
    maxImageSize: PDF_MAX_IMAGE_PIXELS,
    canvasMaxAreaInBytes: PDF_CANVAS_MAX_AREA_BYTES,
    cMapUrl: pdfCMapUrl(),
    cMapPacked: true,
    standardFontDataUrl: pdfStandardFontUrl(),
    wasmUrl: pdfWasmUrl(),
    iccUrl: pdfIccUrl(),
  };
}

async function loadPdfBytesViaIpc(path: string, readGen: number): Promise<Uint8Array> {
  let data: Uint8Array;
  try {
    // Pinned to the snapshot the document on screen was read from (v31 R-08).
    const expectedStamp = pinnedStamps.get(path) ?? docCache.get(path)?.stamp;
    data = await invokeBytes("read_file_bytes", { path, gen: readGen, ...(expectedStamp ? { expectedStamp } : {}) });
  } catch (err) {
    if (err instanceof Error && err.message.includes("Read cancelled")) {
      throw new StalePdfLoadError(path);
    }
    throw err;
  }
  if (readGen !== fileReadGen) throw new StalePdfLoadError(path);
  return data;
}

/** Read an allowlisted file via IPC with stale-read discard (vision / images). */
export async function readAuthorizedFileBytes(
  path: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  throwIfAborted(signal);
  const data = await loadPdfBytesViaIpc(path, fileReadGen);
  throwIfAborted(signal);
  return data;
}

async function loadPdfBytes(path: string, epochAtStart: number): Promise<Uint8Array> {
  const cached = pdfBytesCache.get(path);
  if (cached && cached.buffer.byteLength > 0) {
    touchPdfBytesCache(path);
    return cached;
  }

  const data = await loadPdfBytesViaIpc(path, fileReadGen);
  if (!shouldCommitPdfLoad(path, epochAtStart)) throw new StalePdfLoadError(path);
  if (data.byteLength === 0) throw new Error("Empty PDF file");
  storePdfBytesCache(path, data);
  return data;
}

/** From this size up a PDF is read by range rather than whole (46.0). */
export const RANGE_READ_MIN_BYTES = 24 * 1024 * 1024;
/**
 * pdf.js's range request size: its own default. pdf.js merges adjacent chunks
 * into one request, so a 2 MB image is one read; what the size decides is how
 * much each small object costs. Opening, pdf.js checks the last page exists,
 * and in a flat page tree that reads every page's dictionary: at 1 MiB a chunk
 * that was most of a 200 MB scan, at 64 KiB a few MB (measured: first page of
 * the probe's 200 MB scan in ~500-590 ms at 64 KiB, ~660-730 at 256 KiB,
 * ~1,030-1,120 at 1 MiB, ~940-1,100 read whole).
 */
const RANGE_CHUNK_BYTES = 65536;
/**
 * The most one `read_file_range` call asks for: under the Rust side's 64 MiB
 * cap, and a multiple of the chunk size. pdf.js can ask for more in one
 * request (a page with a huge content stream); that is read in pieces and
 * handed back whole, since pdf.js matches a reply to its request by `begin`.
 */
export const RANGE_READ_MAX_BYTES = 32 * 1024 * 1024;
/**
 * How long one range read may take before it counts as failed (47.0). A local
 * read of the largest piece takes well under a second; a call that never
 * answers left pdf.js waiting on that range with nothing to settle it.
 */
export const RANGE_READ_TIMEOUT_MS = 30_000;
/**
 * Snapshots (`path` + stamp) whose range reads failed once the document was
 * open: read whole the next time they are opened, once (v47 review §3.3-4).
 * Keyed by path alone and never cleared, one timeout used to put a 500 MB file
 * into the JS heap on every open for the rest of the session.
 */
const rangeFailedSnapshots = new Set<string>();
const rangeFailKey = (path: string, stamp: string | undefined) => `${path}\u0000${stamp ?? ""}`;

async function readRange(path: string, begin: number, end: number, stampArg: object): Promise<Uint8Array> {
  if (end - begin <= RANGE_READ_MAX_BYTES) {
    return coerceInvokeBytes(await invokeCmd<unknown>("read_file_range", { path, start: begin, end, ...stampArg }));
  }
  const out = new Uint8Array(end - begin);
  for (let at = begin; at < end; at += RANGE_READ_MAX_BYTES) {
    const to = Math.min(end, at + RANGE_READ_MAX_BYTES);
    const piece = coerceInvokeBytes(await invokeCmd<unknown>("read_file_range", { path, start: at, end: to, ...stampArg }));
    out.set(piece, at - begin);
  }
  return out;
}
/**
 * Open a large PDF by range (46.0), or `null` to read it whole: the file is
 * small, the shell has no range reads, or a range failed (then the whole read
 * is the fallback, so a range path that breaks costs time, not the document).
 */
async function loadPdfByRange(
  path: string,
  epochAtStart: number,
  pdfjs: Awaited<ReturnType<typeof loadPdfJs>>,
): Promise<PDFDocumentProxy | null> {
  const expectedStamp = snapshotStampFor(path);
  const failKey = rangeFailKey(path, expectedStamp);
  if (pdfBytesCache.has(path)) return null;
  // The one whole read this failure earns; the next open tries ranges again.
  if (rangeFailedSnapshots.delete(failKey)) return null;
  const stampArg = expectedStamp ? { expectedStamp } : {};
  let length: number;
  try {
    length = await invokeCmd<number>("pdf_byte_length", { path, ...stampArg });
  } catch {
    return null;
  }
  if (typeof length !== "number" || !Number.isFinite(length) || length < RANGE_READ_MIN_BYTES) return null;
  if (!shouldCommitPdfLoad(path, epochAtStart)) throw new StalePdfLoadError(path);

  const transport = new pdfjs.PDFDataRangeTransport(length, null);
  const state: { failure: unknown; task: { destroy: () => Promise<void> } | null; opened: boolean; aborted: boolean } = {
    failure: null,
    task: null,
    opened: false,
    aborted: false,
  };
  // A failed range read ends the load here, explicitly: destroying the loading
  // task does not reject `task.promise` in this pdf.js, so waiting on that alone
  // left the document opening forever and never reached the whole read (#242).
  let failLoad: (err: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => (failLoad = reject));
  failed.catch(() => {});
  // pdf.js calls this when the loading task or document is destroyed (47.0): a
  // reply that arrives after is dropped, and a load still opening ends now rather
  // than wait on a promise destroy does not settle.
  transport.abort = () => {
    if (state.aborted) return;
    state.aborted = true;
    if (!state.opened) failLoad(new Error("range load aborted"));
  };
  transport.requestDataRange = (begin: number, end: number) => {
    if (state.failure || state.aborted) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`range ${begin}-${end} timed out`)), RANGE_READ_TIMEOUT_MS);
    });
    void Promise.race([readRange(path, begin, end, stampArg), timedOut]).finally(() => clearTimeout(timer)).then(
      (bytes) => {
        if (!state.failure && !state.aborted) transport.onDataRange(begin, bytes);
      },
      (err: unknown) => {
        if (state.failure || state.aborted) return;
        state.failure = err ?? new Error("range read failed");
        failLoad(state.failure);
        if (!state.opened) {
          void state.task?.destroy();
          return;
        }
        // Open already: drop the document rather than keep a dead one cached,
        // and read this file whole when it is next asked for.
        console.warn("[pdf] range read failed after open; the file will be read whole", state.failure);
        rangeFailedSnapshots.add(failKey);
        if (pdfDocCache.get(path)?.loadingTask === state.task) clearPdfCache(path);
        else void state.task?.destroy();
      },
    );
  };
  const task = pdfjs.getDocument({
    ...pdfDocumentInit(null),
    range: transport,
    rangeChunkSize: RANGE_CHUNK_BYTES,
    worker: getSharedPdfWorker(),
  });
  state.task = task;
  try {
    const doc = await Promise.race([task.promise, failed]);
    state.opened = true;
    rangeLoaded.set(path, paintsFinished);
    return doc;
  } catch (err) {
    // Aborted because the document was closed or replaced meanwhile: nothing to fall back to.
    if (state.aborted && !shouldCommitPdfLoad(path, epochAtStart)) throw new StalePdfLoadError(path);
    console.warn("[pdf] range read failed; reading the file whole", state.failure ?? err);
    return null;
  }
}

async function loadPdfDocumentOnce(path: string, epochAtStart: number): Promise<PDFDocumentProxy> {
  const existing = pdfDocCache.get(path);
  if (existing) return existing;
  const stampAtStart = snapshotStampFor(path);
  const pdfjs = await loadPdfJs();
  const doc =
    (await loadPdfByRange(path, epochAtStart, pdfjs)) ??
    (await (async () => {
      const data = await loadPdfBytes(path, epochAtStart);
      // Release our reference before handing `data` to pdf.js so the Worker takes
      // ownership of the underlying ArrayBuffer directly with zero `.slice()` copy.
      clearPdfBytesCache(path);
      return pdfjs.getDocument({ ...pdfDocumentInit(data), worker: getSharedPdfWorker() }).promise;
    })());

  if (!shouldCommitPdfLoad(path, epochAtStart)) {
    void doc.loadingTask.destroy();
    throw new StalePdfLoadError(path);
  }
  pdfDocCache.delete(path);
  pdfDocCache.set(path, doc);
  loadedStamps.set(path, stampAtStart);
  while (pdfDocCache.size > MAX_PDF_DOC_CACHE) {
    const candidate =
      [...pdfDocCache.keys()].find(
        (k) => k !== path && k !== pdfActivePath && k !== stagedPdfPath,
      ) ?? [...pdfDocCache.keys()].find((k) => k !== path);
    if (!candidate) break;
    const evicted = pdfDocCache.get(candidate);
    pdfDocCache.delete(candidate);
    bumpPathEpoch(candidate);
    if (evicted) void evicted.loadingTask.destroy();
  }
  return doc;
}

export async function getPdfDocument(path: string): Promise<PDFDocumentProxy> {
  const cached = pdfDocCache.get(path);
  if (cached) {
    pdfDocCache.delete(path);
    pdfDocCache.set(path, cached);
    return cached;
  }

  const inFlight = inFlightDocs.get(path);
  if (inFlight) return inFlight;

  const load = (async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const epochAtStart = getPathEpoch(path);
      try {
        return await loadPdfDocumentOnce(path, epochAtStart);
      } catch (e) {
        if (e instanceof StalePdfLoadError) {
          const hit = pdfDocCache.get(path);
          if (hit) return hit;
          continue;
        }
        throw e;
      }
    }
    return loadPdfDocumentOnce(path, getPathEpoch(path));
  })();

  inFlightDocs.set(path, load);
  try {
    return await load;
  } finally {
    if (inFlightDocs.get(path) === load) inFlightDocs.delete(path);
  }
}

type RenderParameters = Parameters<PDFPageProxy["render"]>[0];

function isRenderCancelled(e: unknown): boolean {
  return (e as { name?: string })?.name === "RenderingCancelledException";
}

/** Set once a worker render has failed; every later render stays on the main thread. */
let workerRenderingFailed = false;

/**
 * Start a page render, in pdf.js 6's renderer worker where it can (42.x).
 *
 * The render is given only `canvas`: passing `canvasContext` is what kept every
 * page on the main thread before, because a context cannot cross to another
 * thread. With `GlobalWorkerOptions.rendererSrc` set (pdf-loader.ts) and
 * OffscreenCanvas available, the operator list runs in the renderer worker and
 * the main thread only `drawImage`s the finished frame onto `canvas` — which
 * stays an ordinary 2D canvas, so the staging double-buffer and the bitmap
 * cache read it exactly as they did. pdf.js already falls back to the main
 * thread by itself when the worker is unavailable or fails to start; this
 * covers the remaining case, a worker that started and then failed a render:
 * that render is retried once on the main thread (`ctx`), and the session stays
 * there. `onStart` sees each task, for cancellation.
 */
async function renderWithFallback(
  page: PDFPageProxy,
  params: RenderParameters,
  ctx: CanvasRenderingContext2D,
  onStart: (task: RenderTask) => void,
): Promise<void> {
  const task = page.render(workerRenderingFailed ? { ...params, canvasContext: ctx } : params);
  onStart(task);
  try {
    await task.promise;
  } catch (e) {
    if (isRenderCancelled(e) || workerRenderingFailed || !task.isWorkerRendering) throw e;
    workerRenderingFailed = true;
    const retry = page.render({ ...params, canvasContext: ctx });
    onStart(retry);
    await retry.promise;
  }
}

async function paintPage(
  page: PDFPageProxy,
  scale: number,
  quality: PreviewQuality,
  canvas: HTMLCanvasElement,
  intent: RenderIntent = "display",
  isStale?: () => boolean,
  path?: string,
): Promise<PaintResult> {
  const base = page.getViewport({ scale });
  const outputScale = cappedOutputScale(base.width, base.height, getOutputScale(quality));
  const renderScale = scale * outputScale;
  const viewport = page.getViewport({ scale: renderScale });

  const cssWidth = Math.round(base.width);
  const cssHeight = Math.round(base.height);
  const pixelWidth = Math.max(1, Math.round(viewport.width));
  const pixelHeight = Math.max(1, Math.round(viewport.height));

  const prev = activeRenderTasks.get(canvas);
  prev?.cancel();
  const generation = nextCanvasGeneration(canvas);
  // Superseded: the slot moved on, or something newer reached this canvas.
  const superseded = () => canvasGenerations.get(canvas) !== generation || Boolean(isStale?.());

  // Double-buffer re-renders of an already-painted display canvas so zoom,
  // panel resize, and rough→crisp settle never flash blank while pdf.js paints (29.0).
  let targetCanvas = canvas;
  let staging: HTMLCanvasElement | null = null;
  if (
    intent === "display" &&
    canvas.width > 0 &&
    canvas.height > 0 &&
    typeof document !== "undefined"
  ) {
    const candidate = document.createElement("canvas");
    const candidateCtx = candidate.getContext("2d", { alpha: false });
    if (candidateCtx) {
      staging = candidate;
      targetCanvas = candidate;
    }
  }

  targetCanvas.width = pixelWidth;
  targetCanvas.height = pixelHeight;
  if (!staging) {
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.style.maxWidth = "none";
    canvas.style.maxHeight = "none";
  }

  const ctx = targetCanvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas not supported");

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);

  countEvent("raster");
  let task: RenderTask | null = null;
  const cancelTask = () => task?.cancel();
  const paintHandle = { cancel: cancelTask, ...(path !== undefined ? { path } : {}) };
  activePaints.add(paintHandle);
  beginPageRender(page);

  try {
    await renderWithFallback(
      page,
      {
        viewport,
        canvas: targetCanvas,
        intent,
        // ENABLE_STORAGE: as ENABLE, but an annotation stored with `noView` is not painted — how restored
        // PageWise evidence stops being drawn twice (v32, `hideBakedAnnotations`).
        annotationMode: 3,
      },
      ctx,
      (started) => {
        task = started;
        activeRenderTasks.set(canvas, started);
      },
    );
    if (superseded()) {
      // A late finish (v47 review §2.7): the cached raster or newer paint now on
      // the canvas is the right one; copying this over it showed the page at an
      // old size until something else changed.
      return { cssWidth, cssHeight, cancel: cancelTask, cancelled: true };
    }
    if (staging) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      canvas.style.maxWidth = "none";
      canvas.style.maxHeight = "none";
      const destCtx = canvas.getContext("2d", { alpha: false });
      if (destCtx) {
        destCtx.setTransform(1, 0, 0, 1, 0, 0);
        destCtx.imageSmoothingEnabled = false;
        destCtx.drawImage(staging, 0, 0);
      }
    }
  } catch (e) {
    if (isRenderCancelled(e)) {
      return { cssWidth, cssHeight, cancel: cancelTask, cancelled: true };
    }
    throw e;
  } finally {
    if (staging) {
      staging.width = 0;
      staging.height = 0;
    }
    activePaints.delete(paintHandle);
    paintsFinished += 1;
    countEvent("rasterDone");
    if (activeRenderTasks.get(canvas) === task) {
      activeRenderTasks.delete(canvas);
    }
    endPageRender(page);
  }

  return { cssWidth, cssHeight, outputScale, cancel: cancelTask };
}

/**
 * What of a painted canvas goes into the page cache (v47 review §2.9): the
 * canvas itself when it is within {@link MAX_CACHED_BITMAP_BYTES}; else a copy
 * scaled down to that size, if the copy still has a device pixel per CSS pixel;
 * else nothing, and the page is drawn again when the reader returns to it.
 */
function cacheableRaster(canvas: HTMLCanvasElement, outputScale: number): HTMLCanvasElement | null {
  const bytes = canvas.width * canvas.height * 4;
  if (bytes <= MAX_CACHED_BITMAP_BYTES) return canvas;
  const shrink = Math.sqrt(MAX_CACHED_BITMAP_BYTES / bytes) * 0.999;
  if (outputScale * shrink < effectiveDevicePixelRatio() || typeof document === "undefined") return null;
  const copy = document.createElement("canvas");
  copy.width = Math.max(1, Math.floor(canvas.width * shrink));
  copy.height = Math.max(1, Math.floor(canvas.height * shrink));
  const ctx = copy.getContext("2d", { alpha: false });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
  return copy;
}

function applySnapshot(canvas: HTMLCanvasElement, snap: PageRenderSnapshot): void {
  // What the cache puts here wins over a paint still running for this canvas (v47 review §2.7).
  activeRenderTasks.get(canvas)?.cancel();
  activeRenderTasks.delete(canvas);
  nextCanvasGeneration(canvas);
  canvas.width = snap.pixelWidth;
  canvas.height = snap.pixelHeight;
  canvas.style.width = `${snap.cssWidth}px`;
  canvas.style.height = `${snap.cssHeight}px`;
  canvas.style.maxWidth = "none";
  canvas.style.maxHeight = "none";

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas not supported");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, snap.pixelWidth, snap.pixelHeight);
  ctx.drawImage(snap.bitmap, 0, 0);
}

export function tryApplyCachedPage(
  path: string,
  pageNumber: number,
  scaleKey: string,
  quality: PreviewQuality,
  canvas: HTMLCanvasElement,
): boolean {
  const key = findCachedPageKey(path, pageNumber, scaleKey, quality);
  if (!key) return false;
  const cached = getCachedPage(key);
  if (!cached) return false;
  applySnapshot(canvas, cached);
  countEvent("cacheHit");
  return true;
}

async function renderAndCache(
  path: string,
  pageNumber: number,
  scale: number,
  scaleKey: string,
  quality: PreviewQuality,
  canvas: HTMLCanvasElement,
  intent: RenderIntent,
  isStale: () => boolean,
): Promise<RenderResult> {
  const existingKey = findCachedPageKey(path, pageNumber, scaleKey, quality);
  if (existingKey) {
    const cached = getCachedPage(existingKey);
    if (cached && !isStale()) {
      applySnapshot(canvas, cached);
      countEvent("cacheHit");
      const doc = await getPdfDocument(path);
      return { totalPages: doc.numPages, cacheHit: true };
    }
  }

  if (isStale()) {
    const doc = await getPdfDocument(path);
    return { totalPages: doc.numPages, cacheHit: false };
  }

  const epoch = getPathEpoch(path);
  const doc = await getPdfDocument(path);
  // The document was replaced while this waited (v47 review §2.6): its raster is the old file's.
  const stale = () => isStale() || getPathEpoch(path) !== epoch || pdfDocCache.get(path) !== doc;
  if (stale()) {
    return { totalPages: doc.numPages, cacheHit: false, cancelled: true };
  }
  const page = await doc.getPage(pageNumber);
  if (stale()) {
    return { totalPages: doc.numPages, cacheHit: false, cancelled: true };
  }
  retainPdfPageWhile(path, pageNumber);
  try {
    const paint = await paintPage(page, scale, quality, canvas, intent, stale, path);

    if (paint.cancelled || stale()) {
      paint.cancel();
      return { totalPages: doc.numPages, cacheHit: false, cancelled: true };
    }

    const source = cacheableRaster(canvas, paint.outputScale ?? getOutputScale(quality));
    if (source) {
      try {
        const bitmap = await createImageBitmap(source);
        const key = cacheKey(path, pageNumber, scaleKey, quality);
        storePageCache(key, {
          bitmap,
          pixelWidth: source.width,
          pixelHeight: source.height,
          cssWidth: paint.cssWidth,
          cssHeight: paint.cssHeight,
          bytes: source.width * source.height * 4,
        });
      } finally {
        if (source !== canvas) {
          source.width = 0;
          source.height = 0;
        }
      }
    }

    return { totalPages: doc.numPages, cacheHit: false };
  } finally {
    releasePdfPageAfterRender(path, pageNumber);
  }
}

export interface RenderResult {
  totalPages: number;
  cacheHit: boolean;
  cancelled?: boolean;
}

export async function renderPageToCanvas(
  path: string,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale = 1.25,
  priority: RenderPriority = "high",
  quality: PreviewQuality = "crisp",
  scaleKey?: string,
  isStale?: () => boolean,
): Promise<RenderResult> {
  const key = scaleKey ?? `fixed:${scale.toFixed(4)}`;
  const stale = isStale ?? (() => false);
  let result: RenderResult = { totalPages: 0, cacheHit: false, cancelled: true };

  await enqueueRender(priority, async () => {
    if (stale()) return;
    result = await renderAndCache(
      path,
      pageNumber,
      scale,
      key,
      quality,
      canvas,
      "display",
      stale,
    );
  }, path);

  return result;
}

/**
 * Draw one piece of a page at the screen's own resolution (56.0): over a page whose whole canvas would pass the size
 * cap, where the reader looks. `size` is the page's on screen, which the piece is fitted to, so its words lie on the
 * page's own. False when it was cancelled.
 */
export async function renderPageArea(
  path: string,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number,
  size: { width: number; height: number },
  area: PageArea,
  quality: PreviewQuality,
  signal: AbortSignal,
): Promise<boolean> {
  let drawn = false;
  await enqueueRender("high", async () => {
    if (signal.aborted) return;
    const epoch = getPathEpoch(path);
    const page = await (await getPdfDocument(path)).getPage(pageNumber);
    const stale = () => signal.aborted || getPathEpoch(path) !== epoch;
    if (stale()) return;
    const output = cappedOutputScale(area.width, area.height, getOutputScale(quality), MAX_AREA_PIXELS);
    canvas.width = Math.max(1, Math.round(area.width * output));
    canvas.height = Math.max(1, Math.round(area.height * output));
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    const viewport = page.getViewport({ scale: scale * output });
    const x = canvas.width / area.width;
    const y = canvas.height / area.height;
    const transform = [(size.width * x) / viewport.width, 0, 0, (size.height * y) / viewport.height, -area.left * x, -area.top * y];
    let task: RenderTask | null = null;
    const cancel = () => task?.cancel();
    const paintHandle = { cancel, path };
    activePaints.add(paintHandle);
    signal.addEventListener("abort", cancel);
    retainPdfPageWhile(path, pageNumber);
    beginPageRender(page);
    try {
      await renderWithFallback(page, { viewport, canvas, transform, intent: "display", annotationMode: 3 }, ctx, (started) => (task = started));
      drawn = !stale();
    } catch (e) {
      if (!isRenderCancelled(e)) throw e;
    } finally {
      signal.removeEventListener("abort", cancel);
      activePaints.delete(paintHandle);
      endPageRender(page);
      releasePdfPageAfterRender(path, pageNumber);
    }
  }, path);
  return drawn;
}

export interface PdfBookmark {
  title: string;
  /** 1-based page the bookmark points to, or null if it couldn't be resolved. */
  page: number | null;
  /** Nesting depth (0 = top level). */
  level: number;
  /** The point it names on that page, when it names one (51.0). */
  at?: [number, number];
}

/** The point an explicit destination names; the same reading as Rust's `dest_point`. */
export function destPoint(dest: readonly unknown[]): [number, number] | undefined {
  const num = (i: number) => (typeof dest[i] === "number" && Number.isFinite(dest[i]) ? (dest[i] as number) : undefined);
  const fit = (dest[1] as { name?: string } | undefined)?.name;
  const [x, y] =
    fit === "XYZ" ? [num(2), num(3)] : fit === "FitH" || fit === "FitBH" ? [undefined, num(2)] : fit === "FitR" ? [num(2), num(5)] : [];
  return y !== undefined && y > 0 ? [x ?? 0, y] : undefined;
}

async function resolveOutlineDest(
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<Pick<PdfBookmark, "page" | "at"> | null> {
  try {
    let explicit: unknown = dest;
    if (typeof dest === "string") explicit = await doc.getDestination(dest);
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const ref = explicit[0];
    if (!ref || typeof ref !== "object") return null;
    const index = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
    const at = destPoint(explicit);
    return { page: index + 1, ...(at ? { at } : {}) };
  } catch {
    return null;
  }
}

/**
 * The notes already written on this document, across all its pages.
 *
 * Read at open, once, rather than per page: they are what a question about the
 * document may need, and a per-page fetch would mean the assistant could only
 * see notes on pages it had already decided to read — which is backwards, since
 * the notes are part of how it should decide.
 *
 * Bounded by page count for the same reason `collect_positions` is on the Rust
 * side: a thousand-page file is a thousand `getAnnotations` round trips, paid on
 * every open, for a feature most documents do not use.
 */
const ANNOTATION_BATCH_SIZE = 8;
const ANNOTATION_SCAN_BUDGET_MS = 4_000;

export async function getPdfAnnotations(
  path: string,
  totalPages: number,
  maxPages = ANNOTATION_PAGE_LIMIT,
  signal?: AbortSignal,
): Promise<DocAnnotation[] & { complete?: boolean }> {
  if (totalPages <= 0 || signal?.aborted) return [];
  // The limits are for other people's notes. What our own export wrote is the reader's work, or a colleague's:
  // it is all read back, however long the document (52.0: past 400 pages or four seconds it was never seen).
  const ownInside = () => invokeCmd<boolean>("has_evidence_cmd", { path }).then((v) => v === true, () => false);
  let whole = false;
  if (totalPages > maxPages) {
    if (!(await ownInside())) return [];
    whole = true;
  }
  const startEpoch = getPathEpoch(path);
  if (!pdfDocCache.has(path)) await getPdfDocument(path).catch(() => undefined);
  const openedAt = rangeLoaded.get(path);
  if (openedAt !== undefined) await afterFirstPaint(openedAt);
  const deadline = performance.now() + ANNOTATION_SCAN_BUDGET_MS;
  const stopped = () => Boolean(signal?.aborted) || getPathEpoch(path) !== startEpoch;
  const aborted = () => stopped() || (!whole && performance.now() >= deadline);

  try {
    const doc = await getPdfDocument(path);
    if (aborted()) return [];
    const out: DocAnnotation[] & { complete?: boolean } = [];
    // The export's own annotations are the reader's work to restore, not notes: they do not spend the
    // notes' allowance, and a scan cut short by its budget restores nothing (v32, Codex on #208).
    let notes = 0;
    for (let start = 1; start <= totalPages; start += ANNOTATION_BATCH_SIZE) {
      if (start > 1) await new Promise<void>((r) => setTimeout(r, 0));
      if (aborted()) {
        if (stopped() || !(await ownInside())) break;
        whole = true;
      }
      const end = Math.min(totalPages, start + ANNOTATION_BATCH_SIZE - 1);
      const pages = Array.from({ length: end - start + 1 }, (_, i) => start + i);
      const batch = await Promise.all(
        pages.map(async (p) => {
          if (stopped()) return [] as DocAnnotation[];
          const page = await doc.getPage(p);
          try {
            if (stopped()) return [] as DocAnnotation[];
            const raw = await page.getAnnotations();
            return readableAnnotations(raw, p, { includePageWise: true });
          } finally {
            if (pdfActivePath !== path && p > 2 && activePaints.size === 0) {
              page.cleanup?.();
            }
          }
        }),
      );
      for (const pageNotes of batch) {
        for (const a of pageNotes) {
          if (a.pagewise) out.push(a);
          else if (notes < MAX_ANNOTATIONS) (out.push(a), (notes += 1));
        }
      }
    }
    out.complete = !aborted();
    return out;
  } catch {
    return [];
  }
}

/**
 * The numbers printed on the pages, when they differ from the pages' positions.
 *
 * `/PageLabels` is the document's own answer to "what does this page call
 * itself", and pdf.js hands it over whole. Returns null for the common case —
 * no labels, or labels that are just 1..n — so nothing downstream carries a
 * redundant array. Failures return null too: a printed number is an aid, and a
 * document that will not give one still reads fine.
 */
export async function getPdfPageLabels(
  path: string,
  totalPages: number,
): Promise<string[] | null> {
  try {
    const doc = await getPdfDocument(path);
    return normalizeLabels(await doc.getPageLabels(), totalPages);
  } catch {
    return null;
  }
}

/** Rust's `inspect::MAX_OUTLINE_ENTRIES`: the same bound on every outline source. */
export const MAX_PDF_OUTLINE_ENTRIES = 1_000;

/**
 * Flatten a PDF's native bookmark/outline tree (pdf.js getOutline) into a
 * bounded list of { title, page, level }, so the agent can navigate by section
 * instead of scanning per-page previews. Returns [] when the PDF has no outline
 * or on any failure (e.g. an image document).
 *
 * A tree over the bound keeps whole levels, shallowest first: cutting it in
 * document order would drop the last chapters and run the last kept bookmark's
 * section to the end of the book, because its true successor is gone. With
 * whole levels every kept heading's successor at its own level or shallower is
 * kept too, so section ranges stay exact. A tree whose top level alone is over
 * the bound returns [] and the document's other outlines are used instead.
 */
export async function getPdfOutline(
  path: string,
  maxEntries = MAX_PDF_OUTLINE_ENTRIES,
): Promise<PdfBookmark[]> {
  try {
    const doc = await getPdfDocument(path);
    const tree = await doc.getOutline();
    if (!tree || tree.length === 0) return [];
    const allItems: Array<{ title: string; dest: unknown; level: number }> = [];
    const collect = (
      nodes: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>,
      level: number,
    ): void => {
      if (!nodes) return;
      for (const node of nodes) {
        const title = (node.title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
        if (title) {
          allItems.push({ title, dest: node.dest, level });
        }
        if (node.items?.length) {
          collect(node.items, level + 1);
        }
      }
    };
    collect(tree, 1); // As every other outline has it (57.0): from 0 the sidebar drew chapters and their sections as one level.
    let rawItems = allItems;
    if (allItems.length > maxEntries) {
      // The deepest level whose whole tree down to it fits.
      let maxLevel = 0;
      while (allItems.filter((item) => item.level <= maxLevel + 1).length <= maxEntries) {
        maxLevel += 1;
      }
      if (maxLevel < 1) return [];
      rawItems = allItems.filter((item) => item.level <= maxLevel);
    }
    return await Promise.all(
      rawItems.map(async (item) => ({
        title: item.title,
        page: null,
        ...(item.dest != null ? await resolveOutlineDest(doc, item.dest) : null),
        level: item.level,
      })),
    );
  } catch {
    return [];
  }
}

export async function getInitialPageSize(
  path: string,
  pageNumber = 1,
): Promise<{ numPages: number; page: number; size: { width: number; height: number } } | null> {
  try {
    const doc = await getPdfDocument(path);
    if (!doc || typeof doc.numPages !== "number" || doc.numPages < 1) return null;
    const clamped = Math.min(Math.max(1, Math.round(pageNumber)), doc.numPages);
    const page = await doc.getPage(clamped);
    const viewport = page.getViewport({ scale: 1 });
    return {
      numPages: doc.numPages,
      page: clamped,
      size: { width: viewport.width, height: viewport.height },
    };
  } catch {
    return null;
  }
}

export function prerenderPageInIdle(
  path: string,
  pageNumber: number,
  scale: number,
  quality: PreviewQuality,
  scaleKey: string,
  isStale?: () => boolean,
): void {
  if (typeof document === "undefined" || pageNumber < 1) return;
  if (findCachedPageKey(path, pageNumber, scaleKey, quality)) return;
  const scratch = document.createElement("canvas");
  void enqueueRender("low", async () => {
    if (isStale?.() || findCachedPageKey(path, pageNumber, scaleKey, quality)) return;
    try {
      await renderAndCache(
        path,
        pageNumber,
        scale,
        scaleKey,
        quality,
        scratch,
        "display",
        () => Boolean(isStale?.()),
      );
    } finally {
      scratch.width = 0;
      scratch.height = 0;
    }
  }, path).catch(() => {});
}

/**
 * Monotonic token stamped on the shared text-layer container so an older
 * in-flight render (rapid page flips) can never clear or overwrite the DOM
 * that a newer render has populated.
 */
let textLayerRunSeq = 0;

/** pdf.js, once something here has loaded it (for teardown that must not load it). */
let pdfJsLoaded: Awaited<ReturnType<typeof getPdfJs>> | null = null;

async function loadPdfJs(): Promise<Awaited<ReturnType<typeof getPdfJs>>> {
  pdfJsLoaded ??= await getPdfJs();
  return pdfJsLoaded;
}

/** A rendered page text layer, for the slot that owns it. */
export interface TextLayerHandle {
  /**
   * Re-fit the layer to a new zoom in place (42.x). pdf.js 6 positions every
   * span through CSS custom properties scaled by `--total-scale-factor`, so a
   * zoom step is one property and the layer's size — not a cleared container
   * and every span created and measured again, which is what the old effect
   * keyed on `scale` did to each mounted page on every step.
   */
  update(scale: number): void;
  dispose(): void;
}

const NO_TEXT_LAYER: TextLayerHandle = { update() {}, dispose() {} };

/** What pdf.js reads on a page, its letters' places with it: the text layer's own where that is laid out. */
export async function pageTextContent(path: string, page: number): Promise<TextContent> {
  return getTextLayerCache(`${path}|${page}`) ?? (await (await getPdfDocument(path)).getPage(page)).getTextContent();
}

export async function renderTextLayer(
  path: string,
  pageNumber: number,
  scale: number,
  container: HTMLElement,
  isStale?: () => boolean,
): Promise<TextLayerHandle> {
  const runId = String(++textLayerRunSeq);
  container.dataset.pwTextLayerRun = runId;
  const ownsContainer = () => container.dataset.pwTextLayerRun === runId;

  // TextContent is scale-independent — keying by scale would re-fetch the
  // same page's text at every zoom level.
  const layerKey = `${path}|${pageNumber}`;
  const doc = await getPdfDocument(path);
  if (isStale?.() || !ownsContainer()) return NO_TEXT_LAYER;
  const page = await doc.getPage(pageNumber);
  if (isStale?.() || !ownsContainer()) return NO_TEXT_LAYER;
  const viewport = page.getViewport({ scale });

  let textContent = getTextLayerCache(layerKey);
  if (!textContent) {
    textContent = await page.getTextContent();
    if (isStale?.() || !ownsContainer()) return NO_TEXT_LAYER;
    setTextLayerCache(layerKey, textContent);
  }

  const { TextLayer } = await loadPdfJs();
  if (isStale?.() || !ownsContainer()) return NO_TEXT_LAYER;

  // Render into an off-DOM staging element and commit atomically: two
  // overlapping runs (rapid page flips) must never interleave appends into the
  // shared container, and a stale run must never wipe a newer run's output.
  const docDom = container.ownerDocument ?? document;
  const staging = docDom.createElement("div");
  const layer = new TextLayer({
    textContentSource: textContent,
    container: staging,
    viewport,
  });

  await layer.render();
  if (isStale?.() || !ownsContainer()) {
    layer.cancel();
    return NO_TEXT_LAYER;
  }
  noteSpans(layer.textDivs, textContent, viewport);

  // Commit: adopt the spans plus the inline sizing/vars pdf.js set on staging.
  // Explicit px size is the fallback for engines without CSS round() —
  // setLayerDimensions' round()-based values are used where supported (an
  // invalid assignment is simply ignored by CSSOM).
  const fit = (vp: typeof viewport) => {
    container.style.width = `${Math.round(vp.width)}px`;
    container.style.height = `${Math.round(vp.height)}px`;
    if (staging.style.width) container.style.width = staging.style.width;
    if (staging.style.height) container.style.height = staging.style.height;
    // pdf.js v6 positions text spans through CSS custom properties; the layer
    // contract requires --total-scale-factor (CSS px per PDF unit) plus the
    // span rules in App.css (.pdf-text-layer) consuming --font-height /
    // --scale-x / --rotate. Without this, spans render at the inherited font
    // size and selection geometry is wrong at every zoom.
    container.style.setProperty("--total-scale-factor", String(vp.scale));
  };
  fit(viewport);
  const minFontSize = staging.style.getPropertyValue("--min-font-size");
  if (minFontSize) container.style.setProperty("--min-font-size", minFontSize);
  // Carry the page's intrinsic rotation (pdf.js sets data-main-rotation from
  // viewport.rotation): the canvas is painted rotated, and the .pdf-text-layer
  // CSS rotates the span layer to match. Without this a /Rotate 90/180/270
  // page's selection highlights land in the wrong place.
  container.setAttribute(
    "data-main-rotation",
    staging.getAttribute("data-main-rotation") ?? "0",
  );
  // pdf.js measured these words in the page's own language, or in none. Under the app's `lang` the
  // generic fonts are other fonts, and in Chinese every selection ran 20% past its words (53.0).
  container.lang = textContent.lang ?? "";
  // pdf.js ends each line with a break but the last, so what was copied over a page's end ran two words together (56.0).
  const lineEnd = docDom.createElement("br");
  lineEnd.setAttribute("role", "presentation");
  container.replaceChildren(...staging.childNodes, ...(staging.lastElementChild?.tagName === "BR" ? [] : [lineEnd]));

  let currentScale = scale;
  return {
    update(nextScale) {
      if (nextScale === currentScale || !ownsContainer()) return;
      currentScale = nextScale;
      const next = page.getViewport({ scale: nextScale });
      // The `round()` sizes on staging are written in terms of the custom
      // property and so stay correct; only the px fallback is recomputed.
      layer.update({ viewport: next });
      fit(next);
    },
    dispose() {
      layer.cancel();
      if (ownsContainer()) container.innerHTML = "";
    },
  };
}

/**
 * Clear ONLY the rendered page bitmap cache, keeping the loaded pdf.js document
 * and the raw PDF byte cache intact. Used when the render quality changes: the
 * cached bitmaps are quality-specific and must be re-rendered, but there is no
 * need to re-read the file or re-parse the document.
 */
const paintListeners = new Set<(path: string) => void>();

/** A document's pages must be painted again (its baked annotations were hidden). */
export function onPaintInvalidated(fn: (path: string) => void): () => void {
  paintListeners.add(fn);
  return () => paintListeners.delete(fn);
}

/**
 * Stop painting these annotations (pdf.js ids): an exported PDF's own PageWise evidence, once the
 * reader's record holds it as marks. The record then controls what is shown — deleting a restored
 * mark removes it from the page too (v32, Codex on #208).
 */
export async function hideBakedAnnotations(path: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const doc = await getPdfDocument(path);
  let changed = false;
  for (const id of ids) {
    if ((doc.annotationStorage.getRawValue(id) as { noView?: boolean } | undefined)?.noView) continue;
    doc.annotationStorage.setValue(id, { noView: true });
    changed = true;
  }
  if (!changed) return;
  clearPageBitmapCache();
  for (const fn of paintListeners) fn(path);
}

export function clearPageBitmapCache(): void {
  for (const snap of pageCache.values()) snap.bitmap.close();
  pageCache.clear();
  pageCacheBytes = 0;
}

function evictPdfPath(targetPath: string): void {
  bumpPathEpoch(targetPath);
  const doc = pdfDocCache.get(targetPath);
  if (doc) {
    pdfDocCache.delete(targetPath);
    void doc.loadingTask.destroy();
  }
  loadedStamps.delete(targetPath);
  clearPdfBytesCache(targetPath);
  rangeLoaded.delete(targetPath);
  for (const key of [...livePages]) {
    if (key.startsWith(`${targetPath}|`)) livePages.delete(key);
  }
  publishLivePages();
  for (const key of [...textLayerCache.keys()]) {
    if (key.startsWith(`${targetPath}|`)) textLayerCache.delete(key);
  }
  for (const key of [...geometryCache.keys()]) {
    if (key.startsWith(`${targetPath}|`)) geometryCache.delete(key);
  }
  for (const [key, snap] of [...pageCache.entries()]) {
    if (key.startsWith(`${targetPath}|`)) {
      pageCacheBytes = Math.max(0, pageCacheBytes - snap.bytes);
      snap.bitmap.close();
      pageCache.delete(key);
    }
  }
  if (pdfActivePath === targetPath) pdfActivePath = null;
}

export function clearPdfCache(onlyPath?: string): void {
  if (onlyPath !== undefined) {
    if (stagedPdfPath === onlyPath) stagedPdfPath = null;
    evictPdfPath(onlyPath);
    // Its queued and painting renders were for the document just dropped (v47 review §2.6).
    cancelPathRenders(onlyPath);
    if (inFlightDocs.size === 0) bumpFileReadGeneration();
    return;
  }

  const preserve = stagedPdfPath;

  renderEpoch += 1;
  for (const item of renderQueue) item.cancel();
  renderQueue.length = 0;
  for (const paint of activePaints) paint.cancel();
  activePaints.clear();

  if (preserve) {
    for (const p of new Set([
      ...pdfDocCache.keys(),
      ...pdfBytesCache.keys(),
      ...(pdfActivePath ? [pdfActivePath] : []),
    ])) {
      if (p !== preserve) evictPdfPath(p);
    }
    pdfActivePath = null;
    return;
  }

  for (const p of new Set([...pdfDocCache.keys(), ...pathResetWaiters.keys()])) {
    bumpPathEpoch(p);
  }
  if (inFlightDocs.size === 0) bumpFileReadGeneration();
  for (const doc of pdfDocCache.values()) void doc.loadingTask.destroy();
  pdfDocCache.clear();
  loadedStamps.clear();
  livePages.clear();
  publishLivePages();
  clearPdfBytesCache();
  textLayerCache.clear();
  geometryCache.clear();
  for (const snap of pageCache.values()) snap.bitmap.close();
  pageCache.clear();
  pageCacheBytes = 0;
  pdfActivePath = null;
  stagedPdfPath = null;
}

export function disposeDocumentResources(onlyPath?: string, scopePath?: string): void {
  const closingPaths =
    onlyPath !== undefined
      ? [onlyPath].filter((p) => p !== stagedPdfPath)
      : [
          ...new Set([
            ...pdfDocCache.keys(),
            ...(pdfActivePath ? [pdfActivePath] : []),
            ...(scopePath ? [scopePath] : []),
          ]),
        ].filter((p) => p !== stagedPdfPath);
  clearPdfCache(onlyPath);
  // pdf.js keeps per-font measuring canvases and an ascent cache for every text
  // layer it has laid out; they outlive any one document. It declines on its
  // own while a layer is still rendering (42.x).
  pdfJsLoaded?.TextLayer.cleanup?.();
  if (isTauriRuntime()) {
    for (const p of closingPaths) {
      if (p) {
        void invokeCmd("close_document_cmd", { path: p }).catch(() => {});
      }
    }
  }
}

export function __resetPdfForTests(): void {
  pinnedStamps.clear();
  rangeFailedSnapshots.clear();
  pageHolds.clear();
  stagedPdfPath = null;
  pdfActivePath = null;
  inFlightDocs.clear();
  clearPdfCache();
  pathEpochs.clear();
  pathResetWaiters.clear();
}

/** OCR target ~300 DPI (72 PDF points × ~4.17). */
const OCR_RENDER_SCALE = 300 / 72;

/**
 * Scale to hand to {@link paintPage} for an off-screen byte render (vision index)
 * so the encoded long edge lands at `min(edge * OCR_RENDER_SCALE, maxEdge)` pixels
 * regardless of display DPR. paintPage multiplies the scale by `getOutputScale`,
 * so we divide that back out here; otherwise a retina display (outputScale 2)
 * would encode ~2x the pixels for no quality gain — the vision provider downscales
 * to maxEdge server-side anyway.
 */
export function visionRenderScale(
  edge: number,
  maxEdge: number,
  outputScale: number,
): number {
  const targetScale = Math.min(OCR_RENDER_SCALE, maxEdge / edge);
  return outputScale > 0 ? targetScale / outputScale : targetScale;
}

export async function renderThumbnail(
  path: string,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  maxWidth = 96,
  isStale?: () => boolean,
): Promise<void> {
  // Use the dedicated "thumb" lane so a page turn/zoom/resize (which purges the
  // "low" lane) does not cancel this render and leave the thumbnail blank.
  await enqueueRender("thumb", async () => {
    if (isStale?.()) return;
    const doc = await getPdfDocument(path);
    if (isStale?.()) return;
    const page = await doc.getPage(pageNumber);
    if (isStale?.()) return;
    const base = page.getViewport({ scale: 1 });
    const scale = maxWidth / base.width;
    retainPdfPageWhile(path, pageNumber);
    try {
      await paintPage(page, scale, "performance", canvas, "display", isStale, path);
    } finally {
      releasePdfPageAfterRender(path, pageNumber);
    }
  }, path);
}

function settledAcrossReset<T>(path: string, epoch: number, work: Promise<T>): Promise<T> {
  if (epoch !== getPathEpoch(path)) return Promise.reject(new StalePdfLoadError(path));
  return new Promise<T>((resolve, reject) => {
    const onReset = () => reject(new StalePdfLoadError(path));
    let set = pathResetWaiters.get(path);
    if (!set) {
      set = new Set();
      pathResetWaiters.set(path, set);
    }
    set.add(onReset);
    work.then(resolve, reject).finally(() => set?.delete(onReset));
  });
}

/**
 * Paint one page of `path` onto a fresh canvas at `scale`, for an image that
 * leaves the preview (vision, OCR). Retried when the cache is reset or the
 * paint cancelled mid-way — both only mean the document was re-opened — and
 * never returns a half-painted canvas.
 */
async function paintDetached(
  path: string,
  pageNumber: number,
  scaleFor: (page: PDFPageProxy) => number,
  signal?: AbortSignal,
): Promise<{ canvas: HTMLCanvasElement; page: PDFPageProxy }> {
  for (let attempt = 0; ; attempt++) {
    throwIfAborted(signal);
    try {
      const epoch = getPathEpoch(path);
      const doc = await getPdfDocument(path);
      throwIfAborted(signal);
      if (pdfDocCache.get(path) !== doc) throw new StalePdfLoadError(path);
      const page = await settledAcrossReset(path, epoch, doc.getPage(pageNumber));
      const canvas = document.createElement("canvas");
      // The reader's own rendering goes first (19.0). A detached paint is the
      // same document on the same main thread at a larger size, and a page
      // being read must never wait on a page being recognised.
      await displayGate.whenIdle();
      throwIfAborted(signal);
      const paint = await settledAcrossReset(
        path,
        epoch,
        paintPage(page, scaleFor(page), "performance", canvas, "print"),
      );
      throwIfAborted(signal);
      if (!paint.cancelled) return { canvas, page };
    } catch (e) {
      if (!(e instanceof StalePdfLoadError)) throw e;
    }
    // A cancelled paint leaves the canvas partially painted — handing it on
    // would feed a half-rendered page to vision or OCR.
    if (attempt >= 3) throw new DOMException("Page render cancelled", "AbortError");
  }
}

/**
 * The default render for the vision model: 1,024px long edge, JPEG q0.80.
 *
 * It was a 1,568px render at the higher quality (18.0). 20.0 deleted the second
 * path — a page local OCR read poorly used to be sent at the old size — after
 * re-measuring the byte claim that justified it: the larger render is 2.0–2.2×
 * the bytes, not the "three to four" the comment said, and the same model reads
 * the page at this size. `renderPageToJpegBytes` is now the only page render; a
 * figure's region is rendered by `renderRegionToJpegBytes`, whose one caller
 * names its own resolution and says why.
 */
export const VISION_MAX_EDGE = 1_024;
export const VISION_QUALITY = 0.8;

export async function renderPageToJpegBytes(
  path: string,
  pageNumber: number,
  maxEdge = VISION_MAX_EDGE,
  quality = VISION_QUALITY,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const { canvas: offscreen, page } = await paintDetached(
    path,
    pageNumber,
    (p) => {
      const base = p.getViewport({ scale: 1 });
      return visionRenderScale(Math.max(base.width, base.height), maxEdge, getOutputScale("performance"));
    },
    signal,
  );

  try {
    const blob = await new Promise<Blob>((resolve, reject) => {
      offscreen.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
        "image/jpeg",
        quality,
      );
    });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    offscreen.width = 0;
    offscreen.height = 0;
    if (activePaints.size === 0) page.cleanup?.();
  }
}


/**
 * Largest page canvas we will paint to crop a figure out of.
 *
 * A small figure would otherwise demand an enormous page render to reach the
 * caller's target resolution — a 20pt logo at the figure path's 1,568px means
 * painting the page at 78×.
 */
export const MAX_CROP_PAGE_EDGE = 4096;

/**
 * Scale to hand to {@link paintPage} for a region crop, so the crop lands at
 * `maxEdge` pixels on its long edge and the page beneath it stays under
 * {@link MAX_CROP_PAGE_EDGE} — both regardless of display DPR.
 *
 * The same divide {@link visionRenderScale} does, and for the same reason:
 * paintPage multiplies the scale it is given by `getOutputScale`, so a caller
 * that wants a specific pixel count has to divide that multiplier back out.
 * This function was written after that one and did not, so on a retina display
 * a figure crop came out at twice its intended edge — four times the pixels,
 * for an image the vision provider downscales to `maxEdge` on arrival anyway —
 * and the ceiling meant to stop a 24pt logo from demanding an enormous page
 * render was quietly 8192px instead of 4096.
 */
export function regionRenderScale(
  regionEdge: number,
  pageEdge: number,
  maxEdge: number,
  outputScale: number,
): number {
  const targetScale = Math.min(
    maxEdge / regionEdge,
    MAX_CROP_PAGE_EDGE / Math.max(pageEdge, 1),
  );
  return outputScale > 0 ? targetScale / outputScale : targetScale;
}

/** Paint only `rect` of a page (PDF points, bottom-left origin) and hand the canvas to `use`. `here`: not in the renderer worker. */
async function withCrop<T>(
  page: PDFPageProxy,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  rect: PdfRect,
  signal: AbortSignal | undefined,
  here: boolean,
  use: (crop: HTMLCanvasElement, ctx: CanvasRenderingContext2D) => Promise<T>,
): Promise<T> {
  // Only the region is rasterized (v35): the viewport is the page at full render
  // scale, and a translate puts the region's corner at the canvas origin, so pdf.js
  // paints a canvas the size of the region instead of the whole page that was then
  // cropped — less memory and less work by about the page's area over the region's.
  const [ax, ay] = viewport.convertToViewportPoint(rect.x, rect.y);
  const [bx, by] = viewport.convertToViewportPoint(
    rect.x + rect.width,
    rect.y + rect.height,
  );
  const sx = Math.max(0, Math.min(ax, bx));
  const sy = Math.max(0, Math.min(ay, by));
  const sw = Math.min(Math.abs(bx - ax), viewport.width - sx);
  const sh = Math.min(Math.abs(by - ay), viewport.height - sy);
  if (sw < 1 || sh < 1) throw new Error("Figure lies outside the page");

  const crop = document.createElement("canvas");
  try {
    crop.width = Math.max(1, Math.round(sw));
    crop.height = Math.max(1, Math.round(sh));
    const ctx = crop.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, crop.width, crop.height);
    countEvent("raster");
    let task: RenderTask | null = null;
    const paintHandle = { cancel: () => task?.cancel() };
    activePaints.add(paintHandle);
    const onAbort = () => task?.cancel();
    signal?.addEventListener("abort", onAbort);
    try {
      const params: RenderParameters = { viewport, canvas: crop, transform: [1, 0, 0, 1, -sx, -sy], intent: "print", annotationMode: 3 };
      const onStart = (started: RenderTask) => {
        task = started;
        if (signal?.aborted) started.cancel();
      };
      if (here) {
        const started = page.render({ ...params, canvasContext: ctx });
        onStart(started);
        await started.promise;
      } else await renderWithFallback(page, params, ctx, onStart);
    } catch (e) {
      if (isRenderCancelled(e)) {
        throw new DOMException("Page render cancelled", "AbortError");
      }
      throw e;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      activePaints.delete(paintHandle);
    }
    throwIfAborted(signal);
    return await use(crop, ctx);
  } finally {
    crop.width = 0;
    crop.height = 0;
    if (activePaints.size === 0) page.cleanup?.();
  }
}

/**
 * Render just one region of a page as JPEG bytes.
 *
 * Used to send a figure to the vision model on its own, instead of the whole
 * page with the figure somewhere in it. `rect` is in PDF points with a
 * bottom-left origin, as `DocumentModel.figures` reports it; both corners go
 * through the viewport transform so a rotated page crops the right area.
 *
 * `maxEdge` and `quality` are required, not defaulted: this renders whatever
 * the caller asks for, and the one caller (`read-figure.ts`) owns the numbers
 * and the measurement that justifies them.
 */
export async function renderRegionToJpegBytes(
  path: string,
  pageNumber: number,
  rect: PdfRect,
  maxEdge: number,
  quality: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  throwIfAborted(signal);
  const doc = await getPdfDocument(path);
  throwIfAborted(signal);
  const page = await doc.getPage(pageNumber);

  const base = page.getViewport({ scale: 1 });
  const regionEdge = Math.max(rect.width, rect.height);
  if (regionEdge <= 0) throw new Error("Figure has no area to render");
  const pageEdge = Math.max(base.width, base.height);
  const scale = regionRenderScale(
    regionEdge,
    pageEdge,
    maxEdge,
    getOutputScale("performance"),
  );

  const viewport = page.getViewport({ scale: scale * getOutputScale("performance") });
  return withCrop(page, viewport, rect, signal, false, async (crop) => {
    const blob = await new Promise<Blob>((resolve, reject) => {
      crop.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
        "image/jpeg",
        quality,
      );
    });
    return new Uint8Array(await blob.arrayBuffer());
  });
}

/** The scale a figure's look is taken at, whatever the screen, and the most pixels along its edge. */
const PICTURE_SCALE = 2;
const PICTURE_MAX_EDGE = 1_200;

/**
 * How the page is drawn inside `box` (points from the visible page's top left), as a hash of its pixels: the same only
 * when it looks the same (57.0). Null when nothing is drawn there, which any page could say.
 */
export async function regionPicture(path: string, pageNumber: number, box: PdfRect): Promise<string | null> {
  const doc = await getPdfDocument(path);
  const page = await doc.getPage(pageNumber);
  await displayGate.whenIdle();
  const [left, , , top] = page.view as [number, number, number, number];
  const rect = { x: left + box.x, y: top - box.y - box.height, width: box.width, height: box.height };
  const viewport = page.getViewport({ scale: Math.min(PICTURE_SCALE, PICTURE_MAX_EDGE / Math.max(box.width, box.height, 1)) });
  // On this thread always: one renderer's pixels are not another's.
  return withCrop(page, viewport, rect, undefined, true, async (crop, ctx) => {
    const { data } = ctx.getImageData(0, 0, crop.width, crop.height);
    const pixels = new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    if (pixels.every((p) => p === pixels[0])) return null;
    const hash = await crypto.subtle.digest("SHA-256", data);
    const hex = Array.from(new Uint8Array(hash, 0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
    return `${crop.width}x${crop.height} ${hex}`;
  });
}

/**
 * What is needed to turn a point on screen into a point on the PDF page.
 *
 * `convertToPdfPoint` carries the page's intrinsic rotation, so callers must
 * not assume the rendered axes line up with the page's own — a `/Rotate 90`
 * page is painted turned, and its text layer with it.
 */
export interface PageGeometry {
  /** Page size in viewport units at scale 1, i.e. after rotation. */
  viewportWidth: number;
  viewportHeight: number;
  /** Viewport point → PDF user space (bottom-left origin, unrotated). */
  toPdfPoint: (x: number, y: number) => [number, number];
  /** PDF user space → viewport point (top-left origin, rotation applied). */
  toViewportPoint: (x: number, y: number) => [number, number];
  /** The page box in PDF user space: `[x0, y0, x1, y1]`. */
  view: [number, number, number, number];
}

/** A standalone image's URL, new with each version of the file: the WebView does not show a bitmap it cached before a reload. */
export const imageSrc = (path: string, stamp = docCache.get(path)?.stamp ?? "") => `${convertFileSrc(path)}?v=${encodeURIComponent(stamp)}`;

export async function getPageGeometry(
  path: string,
  pageNumber: number,
): Promise<PageGeometry> {
  const key = `${path}|${pageNumber}`;
  const hit = geometryCache.get(key);
  if (hit) {
    geometryCache.delete(key);
    geometryCache.set(key, hit);
    return hit;
  }
  countEvent("geometry");
  if (docCache.get(path)?.kind === "image") {
    // A standalone image's frame is its own (v31.1): one unit per pixel as
    // displayed, bottom-left origin — the frame its OCR words are read in.
    const img = new Image();
    img.src = imageSrc(path);
    await img.decode();
    const h = img.naturalHeight;
    const flip = (x: number, y: number): [number, number] => [x, h - y];
    const geom: PageGeometry = { viewportWidth: img.naturalWidth, viewportHeight: h, toPdfPoint: flip, toViewportPoint: flip, view: [0, 0, img.naturalWidth, h] };
    geometryCache.set(key, geom);
    return geom;
  }
  const doc = await getPdfDocument(path);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const view = page.view as [number, number, number, number];
  const geom: PageGeometry = {
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    toPdfPoint: (x, y) => {
      const [px, py] = viewport.convertToPdfPoint(x, y);
      return [px, py];
    },
    toViewportPoint: (x, y) => {
      const [vx, vy] = viewport.convertToViewportPoint(x, y);
      return [vx, vy];
    },
    view,
  };
  geometryCache.set(key, geom);
  while (geometryCache.size > MAX_GEOMETRY_CACHE) {
    const oldest = geometryCache.keys().next().value;
    if (oldest === undefined) break;
    geometryCache.delete(oldest);
  }
  return geom;
}

/**
 * The size at scale 1 of the pages asked for, so the scrolling column can be
 * laid out before those pages have been drawn.
 *
 * Only the pages asked for: `getPage` is cheap but not free, and pdf.js holds
 * on to every page object it hands out, so measuring a thousand-page document
 * on open is a background chain with no ceiling — for pages the reader may
 * never reach. The caller measures the window it is showing and asks again as
 * the reader moves; until a page has been measured the layout stands it in at
 * the first known size, so this converges rather than blocking.
 */
export async function measurePages(
  path: string,
  pages: number[],
  onMeasured: (measured: Array<{ page: number; size: { width: number; height: number } }>) => void,
  isStale?: () => boolean,
  batchSize = 8,
): Promise<void> {
  if (pages.length === 0) return;
  const doc = await getPdfDocument(path);
  let batch: Array<{ page: number; size: { width: number; height: number } }> = [];
  const flush = () => {
    if (batch.length === 0) return;
    onMeasured(batch);
    batch = [];
  };
  for (const p of pages) {
    if (isStale?.()) return;
    try {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      batch.push({ page: p, size: { width: viewport.width, height: viewport.height } });
      // Measuring loads no operator list, so it holds nothing; a page drawn
      // earlier and since let go is freed here if its cleanup was put off (v47 review §2.8).
      cleanupPageIfUnheld(path, p);
    } catch {
      // A page that will not open keeps the fallback size; the rest still lay
      // out, and rendering it will surface the real error.
    }
    // The first page decides the column's whole shape, so it is published on
    // its own; after that in batches, so a long scroll does not re-lay out the
    // column once per page.
    if (batch.length >= batchSize || p === pages[0]) {
      if (isStale?.()) return;
      flush();
    }
  }
  if (isStale?.()) return;
  flush();
}
