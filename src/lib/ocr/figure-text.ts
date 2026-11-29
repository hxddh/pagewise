/**
 * Text inside figures on pages that have a text layer (v31 A4).
 *
 * A screenshot, a scanned exhibit or a chart pasted in as a picture has words
 * the page's text layer does not: search missed them and a quote of them could
 * not be checked. With the native engine loaded, each such page is read once,
 * after the document's own sweep, and only the lines inside its figures are
 * kept (`linesInside`). They join the page's text under a heading, and their
 * runs join the page's runs, so a citation of them is located like any other.
 *
 * Stored in the document's OCR file as its own section, so a page is read once
 * per file, not once per open.
 */
import { docCache } from "../doc-cache";
import { pagesWithFigures, figuresOnPage } from "../figures";
import { MIN_INDEX_CHARS } from "../page-text-merge";
import type { TextItemRect } from "../types";
import { nativeOcrAvailable, recognizeNativeIn } from "./ocr-native";
import { ocrEnabled, onEngine } from "./ocr-service";
import { readOcrDoc, writeOcrDoc, type StoredOcrPage } from "./ocr-store";
import { ocrTextReplaced } from "./ocr-events";

/** Figures hold small type: read at the resolution Chinese pages get. */
const FIGURE_DPI = 300;

interface FigureState {
  identity: string;
  stamp: string | undefined;
  pages: Map<number, StoredOcrPage>;
  abort: AbortController;
}

const docs = new Map<string, FigureState>();

/** The runs read inside a page's figures, when they have been, for the snapshot open now. */
export function figureRuns(path: string, page: number): TextItemRect[] {
  const state = docs.get(path);
  if (!state || state.stamp !== docCache.get(path)?.stamp) return [];
  return state.pages.get(page)?.items ?? [];
}

function apply(path: string, read: StoredOcrPage): void {
  if (docCache.addFigureText(path, read.page, read.text)) ocrTextReplaced(path);
}

/**
 * Read the figures on this document's text-layer pages, in the background.
 * Runs once per snapshot; a reload (new stamp) or a close stops it.
 */
export async function readFigureText(path: string): Promise<void> {
  const doc = docCache.get(path);
  if (!doc || doc.kind !== "pdf" || !doc.identity || !ocrEnabled()) return;
  const prior = docs.get(path);
  if (prior && prior.identity === doc.identity && prior.stamp === doc.stamp) return;
  forgetFigureText(path);
  const candidates = pagesWithFigures(doc.figures);
  if (candidates.length === 0 || !(await nativeOcrAvailable())) return;
  const state: FigureState = { identity: doc.identity, stamp: doc.stamp, pages: new Map(), abort: new AbortController() };
  docs.set(path, state);
  const live = () => !state.abort.signal.aborted && docs.get(path) === state && docCache.get(path)?.stamp === state.stamp;

  for (const p of await readOcrDoc(state.identity, "figures")) {
    if (!live()) return;
    state.pages.set(p.page, p);
    apply(path, p);
  }
  let dirty = false;
  try {
    for (const page of candidates) {
      if (!live()) return;
      if (state.pages.has(page)) continue;
      const own = docCache.getPages(path).find((p) => p.page === page);
      // Scans are read whole by the OCR service; this is for pages that have words of their own.
      if (!own || (own.source ?? "native") !== "native" || own.text.trim().length < MIN_INDEX_CHARS) continue;
      const rects = figuresOnPage(doc.figures, page).map((f) => f.rect);
      const started = performance.now();
      let read;
      try {
        // In the OCR service's queue, behind the scan sweep: one engine.
        read = await onEngine(path, () => recognizeNativeIn(path, page, rects, own.text, FIGURE_DPI), { background: true });
      } catch {
        // File changed, document closed, or the read failed: try again on the next open.
        return;
      }
      if (!live()) return;
      const stored: StoredOcrPage = { ...read, page, ms: performance.now() - started };
      state.pages.set(page, stored);
      dirty = true;
      apply(path, stored);
    }
  } finally {
    // Pages with nothing in their figures are kept too, so they are not read again.
    if (dirty) void writeOcrDoc(state.identity, "figures", state.pages.values()).catch(() => {});
  }
}

/** The document is closing or changed: stop reading its figures. */
export function forgetFigureText(path: string): void {
  docs.get(path)?.abort.abort();
  docs.delete(path);
}
