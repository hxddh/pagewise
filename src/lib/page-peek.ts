import { renderPageToJpegBytes, renderRegionToJpegBytes } from "./pdf";
import type { PdfRect } from "./types";

/**
 * Small pictures of a place in the document, for a hover card: a link's
 * target page (LinkLayer), a citation's passage (CitationChip, v34). One LRU
 * of Blob URLs for both, keyed by what was drawn, so a card shown twice is
 * drawn once and the URLs are revoked as they fall out.
 */
const MAX_PEEKS = 8;
const peeks = new Map<string, string>();

export const PEEK_EDGE = 520;
const PEEK_QUALITY = 0.78;

export function cachedPeek(key: string): string | null {
  const hit = peeks.get(key);
  if (!hit) return null;
  peeks.delete(key);
  peeks.set(key, hit);
  return hit;
}

function store(key: string, url: string): void {
  const prev = peeks.get(key);
  if (prev && prev !== url) URL.revokeObjectURL(prev);
  peeks.delete(key);
  peeks.set(key, url);
  while (peeks.size > MAX_PEEKS) {
    const oldest = peeks.keys().next().value;
    if (oldest === undefined) break;
    const url = peeks.get(oldest);
    peeks.delete(oldest);
    if (url) URL.revokeObjectURL(url);
  }
}

export function peekKey(path: string, stamp: string, page: number, region?: PdfRect): string {
  const r = region ? `|${[region.x, region.y, region.width, region.height].map(Math.round).join(",")}` : "";
  return `${path}|${stamp}|${page}${r}`;
}

/** The page, or the region of it (absolute PDF points), as a Blob URL — cached. */
export async function renderPeek(
  path: string,
  stamp: string,
  page: number,
  region: PdfRect | undefined,
  signal: AbortSignal,
): Promise<string | null> {
  const key = peekKey(path, stamp, page, region);
  const hit = cachedPeek(key);
  if (hit) return hit;
  if (typeof URL.createObjectURL !== "function") return null;
  const bytes = region
    ? await renderRegionToJpegBytes(path, page, region, PEEK_EDGE, PEEK_QUALITY, signal)
    : await renderPageToJpegBytes(path, page, PEEK_EDGE, PEEK_QUALITY, signal);
  if (signal.aborted) return null;
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/jpeg" }));
  store(key, url);
  return url;
}

/**
 * The box to draw around a passage: its rectangles together, with room for
 * the lines either side, and never narrower than a readable strip.
 */
export function peekRegion(rects: readonly PdfRect[]): PdfRect | undefined {
  if (rects.length === 0) return undefined;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width));
  const y1 = Math.max(...rects.map((r) => r.y + r.height));
  const padX = Math.max(24, (220 - (x1 - x0)) / 2);
  const padY = 36;
  return { x: x0 - padX, y: y0 - padY, width: x1 - x0 + 2 * padX, height: y1 - y0 + 2 * padY };
}

/** Whether any of `page` is on screen in the reading column. */
export function isPageInView(page: number): boolean {
  if (typeof document === "undefined") return false;
  const scroller = document.querySelector<HTMLElement>(".pdf-scroller");
  const slot = scroller?.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"]`);
  if (!scroller || !slot) return false;
  const a = scroller.getBoundingClientRect();
  const b = slot.getBoundingClientRect();
  return b.bottom > a.top && b.top < a.bottom && b.height > 0;
}

/** Test seam. */
export function __resetPeeksForTests(): void {
  for (const url of peeks.values()) URL.revokeObjectURL(url);
  peeks.clear();
}
