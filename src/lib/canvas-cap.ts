/**
 * The most pixels one page canvas holds, and the longest side it may have (v47
 * review §2.9). Past these the page is drawn at a lower output scale and the CSS
 * size stretches it: 400% × DPR 2 on a Letter page asked for 6120×7920 (185 MB
 * per canvas, twice with the staging copy), and an A0 page at 400% for a canvas
 * WebKit refuses outright ("Canvas not supported"). 16 Mpx is pdf.js's own
 * `maxCanvasPixels` on mobile and half its desktop default.
 */
export const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;
export const MAX_CANVAS_SIDE = 16_384;
/** The most pixels of the sharp piece over such a page (56.0): half a page canvas, one at a time. */
export const MAX_AREA_PIXELS = MAX_CANVAS_PIXELS / 2;

/**
 * The output scale a page of `cssWidth` × `cssHeight` CSS px is painted at:
 * `outputScale`, lowered until the canvas fits {@link MAX_CANVAS_PIXELS} and
 * {@link MAX_CANVAS_SIDE} (v47 review §2.9). The page keeps its CSS size; past
 * the cap the browser stretches a canvas with fewer pixels to fill it.
 */
export function cappedOutputScale(cssWidth: number, cssHeight: number, outputScale: number, maxPixels = MAX_CANVAS_PIXELS): number {
  const w = Math.max(1, cssWidth);
  const h = Math.max(1, cssHeight);
  let s = outputScale;
  // A hair under the cap, so rounding a side up cannot carry the canvas over it.
  const budget = maxPixels * 0.999;
  if (w * h * s * s > budget) s = Math.sqrt(budget / (w * h));
  s = Math.min(s, (MAX_CANVAS_SIDE - 1) / w, (MAX_CANVAS_SIDE - 1) / h);
  return s;
}

const deviceScale = () => Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));

/** Whether the cap leaves a page fewer pixels than the screen has for it: it is blurred. */
export function isBlurredByCap(cssWidth: number, cssHeight: number): boolean {
  const dpr = deviceScale();
  return cappedOutputScale(cssWidth, cssHeight, dpr) < dpr * 0.98;
}

/** A piece of a page, in CSS px from its top left corner. */
export interface PageArea {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Whole device pixels at every density in use, 1.25 and 1.5 too: a piece's edge falls between two of them. */
const GRID = 4;

/** What of a page (`size`) is seen through the view (`seen`, in the page's own px), or null. */
export function clipToPage(seen: PageArea, size: { width: number; height: number }): PageArea | null {
  const left = Math.max(0, seen.left);
  const top = Math.max(0, seen.top);
  const width = Math.min(size.width, seen.left + seen.width) - left;
  const height = Math.min(size.height, seen.top + seen.height) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

/** The piece to draw for what is seen: a third of the view more above and below, where that stays as sharp. */
export function areaToDraw(seen: PageArea, size: { width: number; height: number }): PageArea {
  const sharp = seen.width * seen.height * (5 / 3) * deviceScale() ** 2 <= MAX_AREA_PIXELS;
  const more = sharp ? seen.height / 3 : 0;
  const left = Math.floor(seen.left / GRID) * GRID;
  const top = Math.max(0, Math.floor((seen.top - more) / GRID) * GRID);
  const right = Math.min(size.width, Math.ceil((seen.left + seen.width) / GRID) * GRID);
  const bottom = Math.min(size.height, Math.ceil((seen.top + seen.height + more) / GRID) * GRID);
  return { left, top, width: right - left, height: bottom - top };
}

export function covers(area: PageArea, seen: PageArea): boolean {
  return (
    area.left <= seen.left + 0.5 &&
    area.top <= seen.top + 0.5 &&
    area.left + area.width >= seen.left + seen.width - 0.5 &&
    area.top + area.height >= seen.top + seen.height - 0.5
  );
}
