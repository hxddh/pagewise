import { foldWithMap, MAX_SEARCH_HITS } from "../../lib/document-search";
import type { PageGeometry } from "../../lib/pdf";
import { locateQuote } from "../../lib/quote-locate";
import type { TextItemRect } from "../../lib/types";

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
 * Which text runs on this page contain the query.
 *
 * Matching is per run, and runs are lines: a phrase broken across two lines
 * matches neither. That is a real limit of what the extractor reports, and it
 * degrades to "no highlight" rather than to a wrong one.
 */
export function matchingItems(items: TextItemRect[], query: string): TextItemRect[] {
  const needle = query.trim().normalize("NFKC").toLowerCase();
  if (!needle) return [];
  const out: TextItemRect[] = [];
  for (const item of items) {
    if (item.text.normalize("NFKC").toLowerCase().includes(needle)) {
      out.push(item);
      if (out.length >= MAX_BOXES) break;
    }
  }
  if (out.length === 0) {
    const located = locateQuote(items, query);
    if (located.status === "located" && located.items.length >= 2) {
      const firstY = located.items[0]!.rect.y;
      const spansLines = located.items.some((it) => Math.abs(it.rect.y - firstY) > 2);
      if (spansLines) return located.items.slice(0, MAX_BOXES);
    }
  }
  return out;
}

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

/** Roughly how wide a character is set, an em being 1: a run says only how wide all of it is. */
function advance(ch: string): number {
  if (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(ch)) return 1;
  if (/[\sfijlrtI.,;:'!|()[\]]/.test(ch)) return 0.3;
  return /[mwA-Z]/.test(ch) ? 0.7 : 0.5;
}

function widthOf(text: string, end: number): number {
  let sum = 0;
  for (let i = 0; i < Math.min(end, text.length); i += 1) sum += advance(text[i]!);
  return sum;
}

export function subRectForSlice(
  rect: { x: number; y: number; width: number; height: number },
  start: number,
  end: number,
  text: string,
  geometry?: PageGeometry,
): { x: number; y: number; width: number; height: number } {
  const total = widthOf(text, text.length);
  if (total <= 0 || (start <= 0 && end >= text.length)) return rect;
  // By width, not by count (51.0): in "10.2 乙方未按第七条", counting put the box two characters to the right.
  const f0 = widthOf(text, Math.max(0, start)) / total;
  const f1 = widthOf(text, end) / total;
  if (rect.height > rect.width * 1.5) {
    const span = Math.max(rect.width * 0.4, (f1 - f0) * rect.height);
    // A run reads from its top, unless the page is turned so that its bottom is on the reader's left (/Rotate 90).
    const fromBottom = geometry && geometry.toViewportPoint(rect.x, rect.y)[0] < geometry.toViewportPoint(rect.x, rect.y + rect.height)[0] - 1;
    return {
      x: rect.x,
      y: rect.y + (fromBottom ? f0 : 1 - f1) * rect.height,
      width: rect.width,
      height: Math.min(rect.height, span),
    };
  }
  const span = Math.max(rect.height * 0.35, (f1 - f0) * rect.width);
  const x = rect.x + f0 * rect.width;
  return {
    x,
    y: rect.y,
    width: Math.min(rect.x + rect.width - x, span),
    height: rect.height,
  };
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

const squeezed = (s: string) => s.replace(/\s+/g, "");

/**
 * Where the page's own words are, for `[from, to)` of the joined text (53.0): the text layer is laid out by the
 * document's widths, where `boxesForRange` can only estimate them. Null when the layer does not read as the runs
 * do; the estimate stands then.
 */
export function layerBoxesForRange(layer: HTMLElement, joined: string, from: number, to: number): HighlightBox[] | null {
  const needle = squeezed(joined.slice(from, to));
  const page = layer.closest(".pdf-page-slot")?.getBoundingClientRect();
  if (!needle || !page || page.width <= 0 || page.height <= 0) return null;
  // The layer's text without its spaces, and where each character of it is.
  let text = "";
  const at: Array<[Text, number]> = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    for (let i = 0; i < n.data.length; i += 1) {
      if (/\s/.test(n.data[i]!)) continue;
      text += n.data[i];
      at.push([n, i]);
    }
  }
  const nth = squeezed(joined.slice(0, from)).split(needle).length;
  const [inRuns, inLayer] = [squeezed(joined).split(needle), text.split(needle)];
  if (inRuns.length !== inLayer.length) return null;
  const start = inLayer.slice(0, nth).join(needle).length;
  // One box a line: pdf.js may set a line as several spans.
  const boxes: HighlightBox[] = [];
  for (let i = start; i < start + needle.length; ) {
    const [node, first] = at[i]!;
    let last = first;
    for (; i < start + needle.length && at[i]![0] === node; i += 1) last = at[i]![1];
    const range = document.createRange();
    range.setStart(node, first);
    range.setEnd(node, last + 1);
    const r = range.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const box = { left: (r.left - page.left) / page.width, top: (r.top - page.top) / page.height, width: r.width / page.width, height: r.height / page.height };
    const prev = boxes[boxes.length - 1];
    if (prev && box.left >= prev.left && Math.abs(box.top - prev.top) < box.height / 2) prev.width = box.left + box.width - prev.left;
    else boxes.push(box);
  }
  return boxes;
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
  const runs = joinRuns(items);
  const { folded, map } = foldWithMap(runs.joined);
  const target = foldWithMap(query.trim().normalize("NFC")).folded.trim();
  let occ = 0;
  for (let at = folded.indexOf(target); at >= 0 && target && occ < MAX_OCCURRENCES; at = folded.indexOf(target, at + Math.max(1, target.length))) {
    const [from, to] = [map[at]!, map[at + target.length - 1]! + 1];
    const measured = layer && out.length < MAX_BOXES ? layerBoxesForRange(layer, runs.joined, from, to) : null;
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

/** Boxes for every occurrence on this page that matches `query`. */
export function highlightBoxes(
  items: TextItemRect[],
  query: string,
  geometry: PageGeometry,
): HighlightBox[] {
  return highlightOccurrences(items, query, geometry).map((o) => o.box);
}
