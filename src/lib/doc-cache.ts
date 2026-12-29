import { hiddenIn, mergePageTextsOnReload, pickBetterPageText } from "./page-text-merge";
import type { LoadedDocument, PageText, PageTextSource } from "./types";
import { FIGURE_TEXT_HEADING, searchDocumentPages } from "./document-search";
import { clearDocumentIndexState } from "./index-events";
import { flushIndexStore } from "./index-store";

type DocCacheListener = (path: string) => void;

const MAX_CACHED_DOCS = 1;
/** Heads the text read inside a page's figures, after the page's own text (v31 A4). */
export { FIGURE_TEXT_HEADING };
const PIPE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?\s*$/;

/** True when `text` contains a Markdown pipe table (header row + `| --- |` separator). */
export function hasMarkdownTable(text: string): boolean {
  if (!text.includes("|") || !text.includes("---")) return false;
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    if (!PIPE_SEP_RE.test(lines[i]!)) continue;
    const header = lines[i - 1]!.trim();
    if (header.includes("|") && header.replace(/\|/g, "").trim().length > 0) {
      return true;
    }
  }
  return false;
}

export function mergeTablePages(
  existingTablePages: readonly number[] | undefined,
  pages: readonly PageText[],
  dropCandidates?: ReadonlySet<number>,
): number[] | undefined {
  const set = new Set<number>();
  for (const p of existingTablePages ?? []) {
    if (!dropCandidates?.has(p)) set.add(p);
  }
  for (const p of pages) {
    if (hasMarkdownTable(p.text)) set.add(p.page);
  }
  if (set.size === 0 && existingTablePages === undefined) return undefined;
  return [...set].sort((a, b) => a - b);
}

class DocCache {
  private docs = new Map<string, LoadedDocument>();
  private listeners = new Set<DocCacheListener>();

  set(doc: LoadedDocument): void {
    if (!this.docs.has(doc.path) && this.docs.size >= MAX_CACHED_DOCS) {
      const oldest = this.docs.keys().next().value;
      if (oldest) {
        this.docs.delete(oldest);
        clearDocumentIndexState(oldest);
        void flushIndexStore();
      }
    }
    const existing = this.docs.get(doc.path);
    let nextDoc = doc;
    // Merge within one snapshot only: a new stamp's text replaces the old (v31 R-01).
    if (existing && existing.stamp === doc.stamp) {
      const mergedPages = mergePageTextsOnReload(existing.pages, doc.pages);
      nextDoc = { ...doc, pages: mergedPages };
    }
    const tablePages = mergeTablePages(nextDoc.tablePages, nextDoc.pages);
    if (tablePages !== undefined) {
      nextDoc = { ...nextDoc, tablePages };
    }
    this.docs.set(doc.path, nextDoc);
    this.notify(doc.path);
  }

  get(path: string): LoadedDocument | undefined {
    return this.docs.get(path);
  }

  /** True when `path` is a currently-loaded document (used to gate tool file access). */
  has(path: string): boolean {
    return this.docs.has(path);
  }

  getPages(path: string): PageText[] {
    return this.docs.get(path)?.pages ?? [];
  }

  /**
   * Update a page's text immutably: produces a new pages array and a new
   * document object so React state consumers re-render when background
   * vision indexing lands.
   */
  upsertPageText(
    path: string,
    page: number,
    text: string,
    source: PageTextSource = "native",
  ): void {
    this.upsertPageTexts(path, [{ page, text }], source);
  }

  /** The same for many pages at once: one new array and one notice for all of them (58.0). */
  upsertPageTexts(
    path: string,
    texts: ReadonlyArray<{ page: number; text: string }>,
    source: PageTextSource = "native",
  ): void {
    const doc = this.docs.get(path);
    if (!doc) return;

    const byPage = new Map(doc.pages.map((p) => [p.page, p]));
    const drop = new Set<number>();
    for (const { page, text } of texts) {
      const prev = byPage.get(page);
      const merged = pickBetterPageText(prev?.text ?? "", text, prev?.source, source);
      // Provenance follows the text that won, so a later merge still knows which
      // side cost money.
      const mergedSource = prev && merged === prev.text ? prev.source : source;
      byPage.set(page, { page, text: merged, source: mergedSource, ...hiddenIn(mergedSource, prev) });
      if (prev && hasMarkdownTable(prev.text) && !hasMarkdownTable(merged)) drop.add(page);
    }
    const nextPages = [...byPage.values()].sort((a, b) => a.page - b.page);
    const tablePages = mergeTablePages(doc.tablePages, nextPages, drop);
    const nextDoc: LoadedDocument = {
      ...doc,
      pages: nextPages,
      ...(tablePages !== undefined ? { tablePages } : {}),
    };
    this.docs.set(path, nextDoc);
    this.notify(path);
  }

  /**
   * Add the text local OCR read inside a page's figures to the page's own
   * text, once, under `FIGURE_TEXT_HEADING` (v31 A4): searchable and quotable
   * like the rest. Text-layer pages only; a reload replaces the page and the
   * figures are read again for the new snapshot.
   */
  addFigureText(path: string, page: number, text: string): boolean {
    const doc = this.docs.get(path);
    const prev = doc?.pages.find((p) => p.page === page);
    const body = text.trim();
    if (!doc || !prev || !body || (prev.source ?? "native") !== "native" || prev.text.includes(FIGURE_TEXT_HEADING)) return false;
    const next: PageText = { ...prev, text: `${prev.text.trimEnd()}\n\n${FIGURE_TEXT_HEADING}\n${body}` };
    this.docs.set(path, { ...doc, pages: doc.pages.map((p) => (p === prev ? next : p)) });
    this.notify(path);
    return true;
  }

  /**
   * Clear text a vision call produced, so a re-index can produce it again.
   *
   * Only vision text. A re-index runs because the reader changed their vision
   * model, and that has nothing to say about a page whose words came out of the
   * PDF's own text layer — which is also free, re-extracted on every open.
   * Clearing those made them look unindexed, and a page with no usable text is
   * exactly what the indexer sends to vision, so changing the model billed a
   * scan for every text page in the document.
   *
   * `source` is what tells the two apart; documents written before it existed
   * have none, and are treated as native so nothing free is thrown away on a
   * guess.
   *
   * When `pages` is omitted, every vision-indexed page is cleared.
   */
  invalidateIndexedPageText(path: string, pages?: number[]): void {
    const doc = this.docs.get(path);
    if (!doc) return;
    const pageSet = pages ? new Set(pages) : null;
    const clearedPages = new Set<number>();
    let changed = false;
    const nextPages = doc.pages.map((p) => {
      if (pageSet && !pageSet.has(p.page)) return p;
      if (p.source !== "vision") return p;

      if (p.text.trim().length === 0) return p;
      changed = true;
      clearedPages.add(p.page);
      return { page: p.page, text: "", source: undefined };
    });
    if (!changed) return;
    const tablePages = mergeTablePages(doc.tablePages, nextPages, clearedPages);
    this.docs.set(path, {
      ...doc,
      pages: nextPages,
      ...(tablePages !== undefined ? { tablePages } : {}),
    });
    this.notify(path);
  }

  /** Evict a closed document so its pages don't leak across the session. */
  remove(path: string): void {
    if (this.docs.delete(path)) {
      clearDocumentIndexState(path);
      void flushIndexStore();
      this.notify(path);
    }
  }

  clear(): void {
    const paths = [...this.docs.keys()];
    this.docs.clear();
    for (const path of paths) {
      clearDocumentIndexState(path);
      this.notify(path);
    }
  }

  list(): LoadedDocument[] {
    return [...this.docs.values()];
  }

  search(path: string, query: string): Array<{ page: number; snippet: string }> {
    const pages = this.getPages(path);
    return searchDocumentPages(pages, query, 30).map((h) => ({
      page: h.page,
      snippet: h.snippet,
    }));
  }

  /** Subscribe to cache mutations (set/upsert/remove). Returns an unsubscribe fn. */
  subscribe(listener: DocCacheListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(path: string): void {
    for (const listener of this.listeners) {
      try {
        listener(path);
      } catch {
        // A misbehaving subscriber must not break cache updates.
      }
    }
  }
}

export const docCache = new DocCache();
