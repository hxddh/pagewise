import { docCache } from "./doc-cache";
import { MIN_INDEX_CHARS } from "./page-text-merge";

/** Read page text length from docCache (authoritative) with optional React doc fallback. */
export function getPageTextLen(
  path: string,
  page: number,
  fallbackPages?: { page: number; text: string }[],
): number {
  const cached = docCache.getPages(path).find((p) => p.page === page);
  if (cached) return cached.text.trim().length;
  return fallbackPages?.find((p) => p.page === page)?.text.trim().length ?? 0;
}

export function pageHasIndexableText(
  path: string,
  page: number,
  fallbackPages?: { page: number; text: string }[],
): boolean {
  return getPageTextLen(path, page, fallbackPages) >= MIN_INDEX_CHARS;
}

/**
 * True when a page's indexed text did not come from its own text layer: OCR
 * read it, or the layer is a stub too short to index (a scanner's "Page 3 of
 * 10" stamp). Its recognised words then stand in for that layer — for a
 * citation check and for the selectable layer drawn over the scan.
 */
export function ocrStandsInForTextLayer(path: string, page: number): boolean {
  const doc = docCache.get(path);
  const pages = doc?.pages;
  const entry = Array.isArray(pages) ? pages.find((p) => p.page === page) : undefined;
  if (!entry) return false;
  if (entry.source === "ocr") return true;
  // Its words are the viewer's, and only not in its text yet (58.0).
  if (doc?.viewerTextPages?.includes(page)) return false;
  return (entry.source ?? "native") === "native" && entry.text.trim().length < MIN_INDEX_CHARS;
}
