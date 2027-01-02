/**
 * Where each page sits in one continuously scrolling column.
 *
 * PageWise rendered one page at a time and flipped between them. A document is
 * read, not clicked through: a paragraph that crosses a page break, comparing
 * two facing numbers, or scanning for a figure all require the pages to be one
 * surface. All of that geometry lives here, as plain numbers, so the scroller
 * itself has no arithmetic in it.
 *
 * Units are CSS pixels at the current scale. Page 1 is index 0 throughout this
 * module; every page number crossing its boundary is 1-based, as everywhere
 * else in the app.
 */

import type { ZoomMode } from "../../lib/zoom";
import { BESIDE_ROOM } from "./beside-page";

/** A page's intrinsic size in PDF points (scale 1). */
export interface PageSize {
  width: number;
  height: number;
}

export interface PageLayout {
  /** Scrolltop of each page's top edge. */
  tops: number[];
  /** Rendered height of each page. */
  heights: number[];
  /** Rendered width of each page. */
  widths: number[];
  /** Each page's centre, from the column's: 0 unless pages stand side by side (48.0). */
  shifts: number[];
  /** Each page's own scale: the column's, or less for a page fit-width had to fit alone (54.0). */
  scales: number[];
  /** Height of the whole column, including the gap after the last page. */
  total: number;
}

/** Blank space between pages, so a page break is still visible. */
export const PAGE_GAP = 16;

/**
 * Stack pages top to bottom at `scale`.
 *
 * Sizes may be short or contain holes: a document's pages are measured lazily,
 * and until a page has been measured it stands in at the first known size.
 * A column that shifts under the reader as measurements land is worse than one
 * that is briefly approximate, so the fallback is deliberate rather than zero.
 *
 * `room` is `pageRoom`: a page that would be wider than it is drawn at the
 * scale that fits it, alone (54.0). A landscape annex ran off the right edge.
 * `wide` is `wideFit`, where the width is fitted.
 */
export function layoutPages(
  sizes: ReadonlyArray<PageSize | undefined>,
  pageCount: number,
  scale: number,
  gap: number = PAGE_GAP,
  paired = false,
  room = Infinity,
  wide: WideFit | null = null,
): PageLayout {
  const fallback = sizes.find((s): s is PageSize => !!s) ?? { width: 612, height: 792 };
  const tops: number[] = [];
  const heights: number[] = [];
  const widths: number[] = [];
  const shifts: number[] = [];
  const scales: number[] = [];
  let y = gap;
  for (let i = 0; i < pageCount; i++) {
    const size = sizes[i] ?? fallback;
    const fitted = !wide ? scale : isLandscape(size) ? Math.max(scale, wide.height / size.height) : Math.min(scale, wide.portrait / size.width);
    const own = size.width * fitted > room ? room / size.width : fitted;
    const h = Math.max(1, Math.round(size.height * own));
    const w = Math.max(1, Math.round(size.width * own));
    scales.push(own);
    tops.push(y);
    heights.push(h);
    widths.push(w);
    if (!paired) {
      shifts.push(0);
      y += h + gap;
      continue;
    }
    // Pages 1 and 2 face each other, and 3 and 4: both start at the row's top,
    // either side of the middle, and the taller one makes the row's height.
    const right = i % 2 === 1;
    shifts.push(((w + gap) / 2) * (right ? 1 : -1));
    if (right || i === pageCount - 1) y += Math.max(h, right ? heights[i - 1]! : 0) + gap;
  }
  return { tops, heights, widths, shifts, scales, total: y };
}

/**
 * The page the reader is looking at.
 *
 * Three rules, in order.
 *
 * AT THE END OF THE COLUMN, the last page. There is no scroll left to bring a
 * later page forward, so without this the pages sharing the final screenful
 * could never take their turn — a document ending in a short page would report
 * the one before it while the reader stared at the last one.
 *
 * A PAGE YOU CAN SEE THE WHOLE OF is the page you are on, whatever share of the
 * screen its taller neighbours happen to take. This is what the rule below on
 * its own gets wrong: a page shorter than the viewport is covered by more of
 * its neighbour at every scroll position there is, so it could never be
 * current — the number jumped from 5 to 7 past a half-height page 6, and the
 * assistant was told the reader was on 7 while page 6 sat alone and complete in
 * the middle of the screen. Measured, not reasoned: see the note on the
 * round-trip test.
 *
 * OTHERWISE whichever page covers the most of the viewport — not whichever is
 * topmost. Scrolling a tall page's last inch into view should not yet count as
 * being on the next page.
 *
 * Together these make `pageAtScroll(layout, offsetForPage(layout, p), h) === p`
 * hold for every page at any height, which is what keeps navigating to a page
 * and reading the page number back from agreeing with each other.
 */
export function pageAtScroll(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight: number,
): number {
  const count = layout.tops.length;
  if (count === 0) return 1;
  const height = Math.max(1, viewportHeight);
  const top = scrollTop;
  const bottom = scrollTop + height;

  // Only when the column actually scrolls: a document that fits on one screen
  // is at its end from the moment it opens, and opening it on the last page
  // would be absurd.
  if (layout.total > height && top >= layout.total - height - 1) return count;

  let best = -1;
  let bestOverlap = 0;
  for (let i = 0; i < count; i++) {
    const pageTop = layout.tops[i]!;
    const pageBottom = pageTop + layout.heights[i]!;
    if (pageTop >= bottom) break;
    if (pageBottom <= top) continue;
    // Top-down, so this is the FIRST page fully on screen — the one being read
    // rather than the one after it.
    if (pageTop >= top && pageBottom <= bottom) return i + 1;
    const overlap = Math.min(pageBottom, bottom) - Math.max(pageTop, top);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    }
  }
  // A scroll container cannot normally scroll past its content, but a stale
  // offset can arrive from a layout that just shrank. Answering "page 1" there
  // would send the outline, the thumbnails and the assistant's idea of the
  // current page back to the top of the document.
  if (best < 0) {
    const last = count - 1;
    return top >= (layout.tops[last] ?? 0) ? count : 1;
  }
  return best + 1;
}

/**
 * The page the reader is on, given the one the app already names. Of two pages
 * side by side the scroll cannot say which, so the named one stands (48.0).
 */
export function currentPageAtScroll(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight: number,
  named: number,
): number {
  const seen = pageAtScroll(layout, scrollTop, viewportHeight);
  return layout.tops[named - 1] === layout.tops[seen - 1] ? named : seen;
}

/** Where in the view a reader reads: a citation and a search hit are brought to this line too (`offsetForPageRect`). */
export const READING_LINE = 0.3;

/** A place on a page, 0 to 1 down it; past 1 in the gap below. */
export interface ReadingPoint {
  page: number;
  fraction: number;
}

/** What stands at the reading line (55.0). Of two pages side by side it is on the one the app names. */
export function readingPoint(layout: PageLayout, scrollTop: number, viewportHeight: number, named: number): ReadingPoint {
  // A line's height of grace: what was brought to the line, to the pixel, is at it.
  const y = scrollTop + viewportHeight * READING_LINE + 8;
  const at = pageIndexAtScroll(layout, y);
  let i = layout.tops[named - 1] === layout.tops[at] ? named - 1 : at;
  // A row above the named page's is read to its end: its last page.
  while (i < named - 1 && layout.tops[i + 1] === layout.tops[i]) i += 1;
  return { page: i + 1, fraction: Math.max(0, (y - (layout.tops[i] ?? 0)) / Math.max(1, layout.heights[i] ?? 1)) };
}

/** The page a step forward or back lands on: the next row's first when pages stand in pairs. */
export function steppedPage(page: number, direction: 1 | -1, paired: boolean): number {
  return paired ? page - ((page - 1) % 2) + 2 * direction : page + direction;
}

/**
 * Pages to keep mounted: those on screen, plus `overscan` either side.
 *
 * Rendering only what is visible makes scrolling arrive at blank pages; the
 * neighbours are what make it arrive at drawn ones.
 */
export function visibleRange(
  layout: PageLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = 1,
): { first: number; last: number } {
  const count = layout.tops.length;
  if (count === 0) return { first: 1, last: 0 };
  const top = scrollTop;
  const bottom = scrollTop + Math.max(1, viewportHeight);
  let first = count - 1;
  let last = 0;
  let found = false;
  for (let i = 0; i < count; i++) {
    const pageTop = layout.tops[i]!;
    const pageBottom = pageTop + layout.heights[i]!;
    if (pageBottom <= top) continue;
    if (pageTop >= bottom) break;
    found = true;
    if (i < first) first = i;
    if (i > last) last = i;
  }
  // Scrolled past the end, or a layout not yet measured: keep something mounted
  // rather than blanking the view.
  if (!found) {
    const near = Math.min(count - 1, Math.max(0, pageAtScroll(layout, scrollTop, viewportHeight) - 1));
    first = near;
    last = near;
  }
  return {
    first: Math.max(1, first + 1 - overscan),
    last: Math.min(count, last + 1 + overscan),
  };
}

/** Pages either side of those drawn that have their sheet of paper already, and how many at a time: a fast scroll is ahead of the drawing (61.0). */
const SHEETS = 16;
export function sheetRange({ first, last }: { first: number; last: number }, count: number): { first: number; last: number } {
  const step = (n: number, round: (v: number) => number) => round(n / (SHEETS / 2)) * (SHEETS / 2);
  return { first: Math.max(1, step(first - SHEETS, Math.floor)), last: Math.min(count, step(last + SHEETS, Math.ceil)) };
}

/**
 * How wide the scrolled content is in a view `viewWidth` wide. Every page is centred in it.
 *
 * The widest page of the document, not of the pages in view (54.0): followed page by page, the middle
 * moved whenever a wide page came or went, and the page being read slid sideways with it.
 */
export function contentWidth(layout: PageLayout, viewWidth: number): number {
  let widest = 0;
  for (let i = 0; i < layout.widths.length; i++) {
    widest = Math.max(widest, layout.widths[i]! + 2 * Math.abs(layout.shifts[i]!));
  }
  return Math.max(viewWidth, widest + 2 * FRAME_PADDING);
}

/**
 * How far the scroll has to move to keep the reader where they were when the
 * column reflows under them.
 *
 * Pages are measured lazily and stand in at the first known size until they
 * are. Jump to page 50 and everything between page 2 and page 42 is still
 * standing in at page 1's height; scroll back up and each one is measured for
 * the first time as it comes into range, and every page below it — including
 * the one being read — moves by the difference. Measured on a sixty-page
 * document with mixed page heights: the text under the reader leapt 1,110px,
 * more than a full screen, and then 488px again.
 *
 * The correction is the shift of the page the reader is on. Moving the scroll
 * by exactly that keeps both the page and the position within it fixed, so the
 * reflow happens entirely off screen — which is what a reader should never have
 * to notice.
 *
 * Returns 0 when the two layouts are not comparable (a different document, a
 * different scale), because then there is no "same place" to hold.
 */
export function scrollShiftForRelayout(
  prev: PageLayout,
  next: PageLayout,
  scrollTop: number,
  viewportHeight: number,
  /** As in `scrollShiftForScale`: of a pair, the one to hold. */
  page = 0,
): number {
  if (prev === next) return 0;
  if (prev.tops.length !== next.tops.length || prev.tops.length === 0) return 0;
  const at = pageAtScroll(prev, scrollTop, viewportHeight);
  const anchor = page > 0 && prev.tops[page - 1] === prev.tops[at - 1] ? page : at;
  const before = prev.tops[anchor - 1];
  const after = next.tops[anchor - 1];
  if (before === undefined || after === undefined) return 0;
  const shift = after - before;
  // Never scroll above the top of the document to honour a shift.
  return Math.max(-scrollTop, shift);
}

/** Scrolltop that puts `page` at the top of the viewport. */
export function offsetForPage(layout: PageLayout, page: number, gap: number = PAGE_GAP): number {
  const i = Math.min(layout.tops.length - 1, Math.max(0, page - 1));
  if (i < 0) return 0;
  return Math.max(0, (layout.tops[i] ?? 0) - gap);
}

/**
 * The index of the page whose top edge the reader is looking at.
 *
 * Not `pageAtScroll`: that answers "which page is the reader on" — the one
 * covering most of the viewport, or one that fits entirely — and at a page
 * boundary the two disagree. Anchoring has to use the page the text under the
 * viewport actually belongs to, or the ratio is measured against the wrong
 * page and the correction lands the reader somewhere else.
 */
function pageIndexAtScroll(layout: PageLayout, scrollTop: number): number {
  let found = 0;
  for (let i = 0; i < layout.tops.length; i++) {
    if (layout.tops[i]! > scrollTop) break;
    // Of a pair, the left one.
    if (i > 0 && layout.tops[i] === layout.tops[found]) continue;
    found = i;
  }
  return found;
}

/**
 * How far the scroll has to move to keep the reader on the same page, at the
 * same place within it, when the column's scale changes.
 *
 * A scale change is not a reflow of the pages but of everything at once: the
 * margin column opening (the page narrows, so fit-width zooms out), a
 * landscape page being measured mid-document, the reader pressing ⌘+ or ⌘-.
 * Until 20.0 the scroller simply excluded these from its anchoring and let the
 * page-sync effect jump to the page's top, which on a zoom or a panel toggle
 * threw away the reader's place in the page.
 *
 * The correction is by ratio, not by pixels: at a larger scale the same
 * paragraph is the same fraction of the way down a taller page, not the same
 * number of pixels. The fraction is measured against the page under the top of
 * the viewport (not the page the toolbar names — at a boundary those differ),
 * and moving the scroll by exactly the distance between the two positions
 * leaves the text the reader is reading where it was, to within the layout's
 * rounding.
 *
 * Returns 0 when the two layouts are not comparable (a different document),
 * because then there is no "same place" to hold.
 */
export function scrollShiftForScale(
  prev: PageLayout,
  next: PageLayout,
  scrollTop: number,
  minPx = 1,
  /** The page the toolbar names: of a pair, the one to hold (48.0). */
  page = 0,
): number {
  if (prev === next) return 0;
  if (prev.tops.length !== next.tops.length || prev.tops.length === 0) return 0;
  const at = pageIndexAtScroll(prev, scrollTop);
  const i = page > 0 && prev.tops[page - 1] === prev.tops[at] ? page - 1 : at;
  const beforeTop = prev.tops[i];
  const afterTop = next.tops[i];
  if (beforeTop === undefined || afterTop === undefined) return 0;
  const beforeHeight = Math.max(1, prev.heights[i] ?? 1);
  const afterHeight = Math.max(1, next.heights[i] ?? 1);
  // The offset is not clamped to the page: at the very top of the document the
  // reader is in the gap above page 1, and a ratio of 0 there would scroll them
  // down to the page's top. The scale ratio maps that offset like any other, and
  // the guard below keeps a stale position (the column shrank under it) from
  // throwing the reader more than a page away.
  const ratio = Math.min(2, Math.max(-1, (scrollTop - beforeTop) / beforeHeight));
  const target = afterTop + ratio * afterHeight;
  // Never scroll above the top of the document to honour a shift, and never
  // move for less than `minPx`: callers without sub-pixel accumulation default
  // to 1px so tiny layout rounding does not suppress user scroll.
  const shift = Math.max(-scrollTop, target - scrollTop);
  return Math.abs(shift) < minPx ? 0 : shift;
}

/**
 * The widest a portrait page is drawn by fit-width (39.0): a book-like measure on a wide
 * window instead of poster-sized 10pt type. What "Comfortable" was before it was
 * folded into fit-width; a reader who wants larger picks a percentage.
 */
export const FIT_WIDTH_MAX_PAGE_WIDTH = 920;

/**
 * The most a portrait page fitted to the width is wide while an answer is up (59.0): it gives up to 15% for the
 * answer to stand beside it. Where that is not enough the page is left alone, and the answer lies over its corner.
 */
export function askedPortrait(containerWidth: number): number {
  const left = containerWidth - BESIDE_ROOM;
  return left >= 0.85 * Math.min(FIT_WIDTH_MAX_PAGE_WIDTH, containerWidth - 2 * FRAME_PADDING) ? left : Infinity;
}

/** The page's margin on each side, and the dots' strip where cards do not fit. */
export const FRAME_PADDING = 24;
const PADDING = { left: FRAME_PADDING, right: FRAME_PADDING };

/**
 * The widest the margin's cards are drawn (20.0; 240 since 38.0): at 188 a card was about
 * 160px of text, four or five words a line.
 */
export const MARGIN_COLUMN_WIDTH = 240;
/** Narrower than this a card is a word or two a line: the notes are dots then. */
export const MIN_MARGIN_COLUMN_WIDTH = 136;

/**
 * The width of a page's strip in the margin (52.0): the room the centred page leaves beside it, when that
 * holds a card. The page never gives way: it used to narrow, or slide 60px to the left, the moment the
 * first note was made — under the sentence being read.
 */
export function marginStripWidth(outerWidth: number, pageWidth: number, cards: boolean): number {
  const room = Math.floor((outerWidth - pageWidth) / 2);
  return cards && room >= MIN_MARGIN_COLUMN_WIDTH ? Math.min(MARGIN_COLUMN_WIDTH, room) : FRAME_PADDING;
}

/**
 * The page fit-width fits (39.0): the widest page when the parse measured every
 * page up front, otherwise page 1 (the first known page until it is measured).
 *
 * Until 39.0 this was the widest page measured *so far*, so the first landscape
 * page a reader scrolled to rezoomed the whole document under them.
 */
export function fitWidthReference(
  sizes: ReadonlyArray<PageSize | undefined>,
  allMeasured: boolean,
): PageSize | undefined {
  if (allMeasured) {
    let widest: PageSize | undefined;
    for (const size of sizes) if (size && (!widest || size.width > widest.width)) widest = size;
    return widest;
  }
  return sizes[0] ?? sizes.find((s): s is PageSize => !!s);
}

function isLandscape(size: PageSize): boolean {
  return size.width > size.height;
}

/** What fit-width holds single pages to, beside the column's scale. */
export interface WideFit {
  /** A landscape page is drawn at least as large as shows it whole in this height. */
  height: number;
  /** And a portrait one no wider than this. */
  portrait: number;
}

/**
 * How landscape pages are fitted to the width (57.0). The book-like measure is a portrait page's: a slide held to it
 * was half the size "Fit page" gave it on a wide screen. `src-tauri/src/first_view.rs` (`placed`) has the same rule.
 */
export function wideFit(ref: PageSize | undefined, viewportHeight: number, gap: number = PAGE_GAP, most = Infinity): WideFit {
  return {
    height: Math.max(0, viewportHeight - gap * 2),
    // Beside a page larger than the measure, the portrait ones keep it.
    portrait: Math.min(most, ref && isLandscape(ref) ? FIT_WIDTH_MAX_PAGE_WIDTH : Infinity),
  };
}

/**
 * Scale that fits the reference page's width: a portrait page capped at `FIT_WIDTH_MAX_PAGE_WIDTH`, a landscape
 * one there or where it shows whole in `viewportHeight`, whichever is larger.
 */
export function fitWidthScale(
  sizes: ReadonlyArray<PageSize | undefined>,
  containerWidth: number,
  padding: { left: number; right: number } = PADDING,
  allMeasured = false,
  viewportHeight = 0,
): number {
  const ref = fitWidthReference(sizes, allMeasured);
  if (!ref || ref.width <= 0) return 1;
  const most = isLandscape(ref) ? (wideFit(ref, viewportHeight).height * ref.width) / ref.height : 0;
  const usable = Math.max(1, containerWidth - padding.left - padding.right);
  return Math.min(Math.max(FIT_WIDTH_MAX_PAGE_WIDTH, most), usable) / ref.width;
}

/**
 * Scale that fits two facing pages whole (48.0). By the document's reference
 * page, not the current one: a scale that followed the page would change under
 * the reader at every odd-sized sheet.
 */
export function twoPageScale(
  sizes: ReadonlyArray<PageSize | undefined>,
  containerWidth: number,
  viewportHeight: number,
  padding: { left: number; right: number } = PADDING,
  allMeasured = false,
  gap: number = PAGE_GAP,
): number {
  const ref = fitWidthReference(sizes, allMeasured);
  if (!ref || ref.width <= 0 || ref.height <= 0) return 1;
  const usableW = Math.max(1, containerWidth - padding.left - padding.right - gap);
  const usableH = Math.max(1, viewportHeight - gap * 2);
  return Math.min(usableW / (ref.width * 2), usableH / ref.height);
}

/**
 * The most a page may be wide in a view that fits the width, one page across or two: a wider one is drawn smaller,
 * alone (54.0; for two pages 56.0, where a larger sheet on the left opened cut off by 182px).
 */
export function pageRoom(zoom: ZoomMode, containerWidth: number, gap: number = PAGE_GAP): number {
  if (containerWidth <= 0 || (zoom !== "fit-width" && zoom !== "two-page")) return Infinity;
  const width = Math.max(1, containerWidth - 2 * FRAME_PADDING);
  return zoom === "two-page" ? Math.max(1, Math.floor((width - gap) / 2)) : width;
}

/**
 * Scale that fits the whole current page (both width and height) inside the viewport.
 */
export function fitPageScale(
  sizes: ReadonlyArray<PageSize | undefined>,
  containerWidth: number,
  viewportHeight: number,
  padding: { left: number; right: number } = PADDING,
  currentPage = 1,
  gap: number = PAGE_GAP,
): number {
  const usableW = Math.max(1, containerWidth - padding.left - padding.right);
  const usableH = Math.max(1, viewportHeight - gap * 2);
  const target =
    sizes[Math.max(0, currentPage - 1)] ??
    sizes.find((s): s is PageSize => !!s) ?? { width: 612, height: 792 };
  if (target.width <= 0 || target.height <= 0) return 1;
  return Math.min(usableW / target.width, usableH / target.height);
}

/**
 * Scroll offset that brings a normalized `[topFraction, topFraction + heightFraction]`
 * box on `page` into the comfortable reading band of the viewport, or `null` when
 * the box is already comfortably in view.
 */
export function offsetForPageRect(
  layout: PageLayout,
  page: number,
  topFraction: number,
  heightFraction: number,
  viewportHeight: number,
  currentScrollTop: number,
): number | null {
  const i = Math.min(layout.tops.length - 1, Math.max(0, page - 1));
  if (i < 0) return null;
  const pageTop = layout.tops[i] ?? 0;
  const pageHeight = layout.heights[i] ?? 0;
  if (pageHeight <= 0 || viewportHeight <= 0) return offsetForPage(layout, page);

  const clampedTop = Math.min(1, Math.max(0, topFraction));
  const clampedH = Math.min(1 - clampedTop, Math.max(0, heightFraction));
  const boxTop = pageTop + clampedTop * pageHeight;
  const boxBottom = boxTop + Math.max(18, clampedH * pageHeight);

  const comfortTop = currentScrollTop + viewportHeight * 0.12;
  const comfortBottom = currentScrollTop + viewportHeight * 0.84;
  if (boxTop >= comfortTop && boxBottom <= comfortBottom) {
    return null;
  }

  const maxScroll = Math.max(0, layout.total - viewportHeight);
  const desired = Math.round(boxTop - viewportHeight * READING_LINE);
  return Math.min(maxScroll, Math.max(0, desired));
}

/** The part of a page a reveal brings into view, as fractions of the page. */
export interface PageFrame {
  topFraction: number;
  heightFraction: number;
  leftFraction: number;
  widthFraction: number;
}

/** The frame around `boxes` (one quote's lines, one mark's), `null` for none. */
export function frameAround(
  boxes: ReadonlyArray<{ left: number; top: number; width: number; height: number }>,
): PageFrame | null {
  if (boxes.length === 0) return null;
  const top = Math.min(...boxes.map((b) => b.top));
  const left = Math.min(...boxes.map((b) => b.left));
  return {
    topFraction: top,
    heightFraction: Math.max(0.02, Math.max(...boxes.map((b) => b.top + b.height)) - top),
    leftFraction: left,
    widthFraction: Math.max(...boxes.map((b) => b.left + b.width)) - left,
  };
}

/**
 * The scrollLeft that shows `[left, left + width]` in a view `viewWidth` wide, or
 * `null` when it is in view already (48.0): zoomed in, a search hit near the page's
 * right edge was scrolled to and stayed off the screen.
 */
export function scrollLeftForBox(left: number, width: number, viewWidth: number, scrollLeft: number): number | null {
  if (left >= scrollLeft && left + width <= scrollLeft + viewWidth) return null;
  return Math.max(0, Math.round(width < viewWidth ? left - (viewWidth - width) / 2 : left - FRAME_PADDING));
}
