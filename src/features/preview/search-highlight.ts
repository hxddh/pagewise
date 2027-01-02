import { foldWithMap, MAX_SEARCH_HITS } from "../../lib/document-search";
import type { PageGeometry } from "../../lib/pdf";
import { lettersBox } from "../../lib/letter-places";
import { locateQuote } from "../../lib/quote-locate";
import { lettersOf, measuredPart, quotedPart, squeezed, subRectForSlice, type Letters } from "../../lib/quote-rect";
import type { PdfRect, QuoteRect, TextItemRect } from "../../lib/types";

/**
 * A highlight box as fractions of the page, measured from its top-left.
 *
 * Fractions rather than pixels so the boxes track zoom, window resizes and
 * device pixel ratio without anyone recomputing them.
 */
export interface HighlightBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Cap the boxes drawn for one page — a one-letter query matches everything. */
const MAX_BOXES = 60;
/** Every hit the search lists has its occurrence here, so stepping to it lands on it (v31.2). */
const MAX_OCCURRENCES = MAX_SEARCH_HITS;

/**
 * Place a rectangle reported in PDF points onto the rendered page.
 *
 * The page may carry an intrinsic rotation, so both corners go through the
 * viewport transform and are normalized afterwards — the same reason
 * `clientRectToPageRect` does it in the other direction.
 */
export function pdfRectToBox(
  rect: { x: number; y: number; width: number; height: number },
  geometry: PageGeometry,
): HighlightBox {
  const w = geometry.viewportWidth > 0 ? geometry.viewportWidth : 1;
  const h = geometry.viewportHeight > 0 ? geometry.viewportHeight : 1;
  const [ax, ay] = geometry.toViewportPoint(rect.x, rect.y);
  const [bx, by] = geometry.toViewportPoint(rect.x + rect.width, rect.y + rect.height);

  // Clamped to the page. 6.2 stopped a region drag from running off the page's
  // edge, but only at the point where marks are made — every mark written by an
  // earlier build is still in the file, and an unclamped box draws outside its
  // page and over the neighbouring one. A rectangle that does not touch the
  // page at all comes back empty, which draws nothing.
  const left = clamp01(Math.min(ax, bx) / w);
  const right = clamp01(Math.max(ax, bx) / w);
  const top = clamp01(Math.min(ay, by) / h);
  const bottom = clamp01(Math.max(ay, by) / h);

  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
}

/**
 * Place a rectangle measured from the page's TOP-left edge. PDF space (what `pdfRectToBox` takes, as
 * `page_text_items` and links report it) has its origin at the bottom-left; the reader's marks are top-left
 * (`clientRectToPageRect`, for `extract_region`). Drawn through the other convention every mark appeared
 * mirrored about the page's middle — exactly right for a box symmetric about it, so invisible in the first
 * test one writes. Converted here, marks on disk need no migration.
 */
export function topLeftRectToBox(
  rect: { x: number; y: number; width: number; height: number },
  geometry: PageGeometry,
): HighlightBox {
  const [viewLeft, viewBottom, , viewTop] = geometry.view;
  return pdfRectToBox(
    {
      x: rect.x + viewLeft,
      // `y` is the distance DOWN from the page's top edge to the rect's top;
      // PDF wants the distance UP from its bottom edge to the rect's bottom.
      y: viewTop - rect.y - rect.height,
      width: rect.width,
      height: rect.height,
    },
    geometry,
  );
  // viewBottom is unused deliberately: `pdfRectToBox` puts both corners through
  // the viewport transform, which already accounts for a non-zero lower edge.
  void viewBottom;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export interface HighlightOccurrence {
  box: HighlightBox;
  /** 0-based match ordinal on the page, matching `DocumentSearch` hit order. */
  occurrence: number;
}

/** The page's runs as one text, a line each, and where each starts in it. */
export function joinRuns(items: readonly TextItemRect[]): { texts: string[]; starts: number[]; joined: string } {
  const texts = items.map((item) => item.text.normalize("NFC"));
  const starts: number[] = [];
  let joined = "";
  for (const t of texts) {
    starts.push(joined.length);
    joined += `${t}\n`;
  }
  return { texts, starts, joined };
}

/** A box on each run that `[from, to)` of the joined text touches. */
export function boxesForRange(
  items: readonly TextItemRect[],
  { texts, starts }: { texts: readonly string[]; starts: readonly number[] },
  from: number,
  to: number,
  geometry: PageGeometry,
): HighlightBox[] {
  return items.flatMap((item, i) => {
    const [s0, s1] = [Math.max(from, starts[i]!), Math.min(to, starts[i]! + texts[i]!.length)];
    if (s0 >= s1) return [];
    return [pdfRectToBox(subRectForSlice(item.rect, s0 - starts[i]!, s1 - starts[i]!, texts[i]!, geometry), geometry)];
  });
}

type PageBox = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** The layer's letters, in pixels from the page's top left. Null while the page is not laid out. */
function layerLetters(layer: HTMLElement): { page: PageBox; letters: Letters } | null {
  const page = layer.closest(".pdf-page-slot")?.getBoundingClientRect();
  if (!page || !(page.width > 0 && page.height > 0)) return null;
  const texts: Array<readonly [Text, string]> = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) texts.push([n, n.data]);
  const letters = lettersOf(texts, (node, first, end) => {
    const range = document.createRange();
    range.setStart(node, first);
    range.setEnd(node, end);
    const r = lettersBox(range) ?? range.getBoundingClientRect();
    return { x: r.left - page.left, y: r.top - page.top, width: r.width, height: r.height };
  });
  return { page, letters };
}

const ofPage = (r: PdfRect, page: PageBox): HighlightBox => ({ left: r.x / page.width, top: r.y / page.height, width: r.width / page.width, height: r.height / page.height });

/**
 * Where the page's own words are, for `[from, to)` of the joined text (53.0): the text layer is laid out by the
 * document's widths, where `boxesForRange` can only estimate them. Null when the layer does not read as the runs
 * do; the estimate stands then.
 */
export function layerBoxesForRange(layer: HTMLElement, joined: string, from: number, to: number): HighlightBox[] | null {
  const needle = squeezed(joined.slice(from, to));
  const laid = needle ? layerLetters(layer) : null;
  if (!laid) return null;
  const { page, letters } = laid;
  const nth = squeezed(joined.slice(0, from)).split(needle).length;
  const [inRuns, inLayer] = [squeezed(joined).split(needle), letters.text.split(needle)];
  if (inRuns.length !== inLayer.length) return null;
  const start = inLayer.slice(0, nth).join(needle).length;
  // One box a line: pdf.js may set a line as several spans.
  const boxes: HighlightBox[] = [];
  for (const piece of letters.boxes(start, start + needle.length - 1) ?? []) {
    const box = ofPage(piece, page);
    const prev = boxes[boxes.length - 1];
    if (prev && box.left >= prev.left && Math.abs(box.top - prev.top) < box.height / 2) prev.width = box.left + box.width - prev.left;
    else boxes.push(box);
  }
  return boxes.length > 0 ? boxes : null;
}

/**
 * A located quote's boxes (55.0): the words it takes of a run, not the run. Measured on the page's text layer where
 * that has them, and estimated from the run where it does not.
 */
export function quoteBoxes(rects: readonly QuoteRect[], geometry: PageGeometry, layer?: HTMLElement | null): HighlightBox[] {
  const laid = layer && rects.some((r) => r.part) ? layerLetters(layer) : null;
  return rects.map((rect) => {
    const near = pdfRectToBox(quotedPart(rect, geometry), geometry);
    if (!laid || !rect.part) return near;
    const { page, letters } = laid;
    const px = (b: HighlightBox) => ({ x: b.left * page.width, y: b.top * page.height, width: b.width * page.width, height: b.height * page.height });
    const words = measuredPart({ ...px(pdfRectToBox(rect, geometry)), part: rect.part }, px(near), letters);
    return words ? ofPage(words, page) : near;
  });
}

/** As tall as their lines are (61.0), as a selection and a mark of the same words: a run's own box has no room for what hangs below the line. */
export function onTheirLines(boxes: readonly HighlightBox[], layer: HTMLElement | null): HighlightBox[] {
  const page = layer?.closest(".pdf-page-slot")?.getBoundingClientRect();
  if (!layer || !page || !(page.width > 0 && page.height > 0) || boxes.length === 0) return [...boxes];
  const lines = [...layer.querySelectorAll("span:not(.markedContent)")]
    .map((span) => span.getBoundingClientRect())
    .filter((r) => r.width > r.height)
    .map((r) => ofPage({ x: r.left - page.left, y: r.top - page.top, width: r.width, height: r.height }, page));
  return boxes.map((box) => {
    const middle = box.top + box.height / 2;
    const line = lines.find((l) => l.top < middle && middle < l.top + l.height && l.left < box.left + box.width && box.left < l.left + l.width);
    // Of another size, it is not this line: text that stands over text, or a turned one.
    return line && line.height < box.height * 2 && box.height < line.height * 2 ? { ...box, top: line.top, height: line.height } : box;
  });
}

/** Occurrence-level boxes for `query` on one page, numbered as the search's hits so Enter / ⌘G step to each. */
export function highlightOccurrences(
  items: TextItemRect[],
  query: string,
  geometry: PageGeometry,
  /** The page's text layer once it is laid out: a box then lies on the word, not near it (54.0). */
  layer?: HTMLElement | null,
): HighlightOccurrence[] {
  const needle = query.trim().normalize("NFKC").toLowerCase();
  if (!needle) return [];

  // Matched as the search matches (v31.2): over the page's runs as one text, whitespace, line wraps and
  // hyphenation folded, so occurrence N here is hit N in the list, across lines too.
  const out: HighlightOccurrence[] = [];
  // The layer sets a vertical line two fifths of a letter to the side; its runs say where it is, and are evenly set (58.0).
  const measurable = layer && !items.some((it) => it.layout);
  const runs = joinRuns(items);
  const { folded, map } = foldWithMap(runs.joined);
  const target = foldWithMap(query.trim().normalize("NFC")).folded.trim();
  let occ = 0;
  for (let at = folded.indexOf(target); at >= 0 && target && occ < MAX_OCCURRENCES; at = folded.indexOf(target, at + Math.max(1, target.length))) {
    const [from, to] = [map[at]!, map[at + target.length - 1]! + 1];
    const measured = measurable && out.length < MAX_BOXES ? layerBoxesForRange(layer, runs.joined, from, to) : null;
    (measured ?? boxesForRange(items, runs, from, to, geometry)).forEach((box) => {
      // Past the cap boxes are not drawn, but each occurrence keeps its first box to step and scroll to.
      if (out.length < MAX_BOXES || !out.some((o) => o.occurrence === occ)) out.push({ box, occurrence: occ });
    });
    occ += 1;
  }

  if (out.length === 0) {
    const located = locateQuote(items, query);
    if (located.status === "located" && located.items.length >= 2) {
      const firstY = located.items[0]!.rect.y;
      const spansLines = located.items.some((it) => Math.abs(it.rect.y - firstY) > 2);
      if (spansLines) {
        for (const it of located.items.slice(0, MAX_BOXES)) {
          out.push({ box: pdfRectToBox(it.rect, geometry), occurrence: 0 });
        }
      }
    }
  }
  return out;
}
