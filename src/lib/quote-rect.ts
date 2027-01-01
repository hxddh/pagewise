/**
 * How far along its run a place is, where only the run's box is known (51.0; apart from the search's boxes since
 * 55.0, so the marks and the exported copy take the quoted words and not their lines).
 */
import { placedItems } from "./letter-places";
import { getPageGeometry, pageTextContent, type PageGeometry } from "./pdf";
import { unionRect } from "./quote-locate";
import type { PdfRect, QuoteRect } from "./types";

/** Roughly how wide a character is set, an em being 1: a run says only how wide all of it is. */
function advance(ch: string): number {
  if (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(ch)) return 1;
  if (/[\sfijlrtI.,;:'"!|()[\]/-]/.test(ch)) return 0.3;
  return /[mwA-Z]/.test(ch) ? 0.7 : 0.5;
}

function widthOf(text: string, end: number): number {
  let sum = 0;
  for (let i = 0; i < Math.min(end, text.length); i += 1) sum += advance(text[i]!);
  return sum;
}

const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

export function subRectForSlice(rect: PdfRect, start: number, end: number, text: string, geometry?: PageGeometry): PdfRect {
  const total = widthOf(text, text.length);
  const { x, y, width, height } = rect;
  const rtl = RTL.test(text);
  // Hebrew with words of ours in it reads both ways: where a part of it is, the run's box does not say.
  if (total <= 0 || (start <= 0 && end >= text.length) || (rtl && /[A-Za-z]/.test(text))) return { x, y, width, height };
  // By width, not by count (51.0): in "10.2 乙方未按第七条", counting put the box two characters to the right.
  const f0 = widthOf(text, Math.max(0, start)) / total;
  const f1 = widthOf(text, end) / total;
  if (height > width * 1.5) {
    const span = Math.max(width * 0.4, (f1 - f0) * height);
    // A run reads from its top, unless the page is turned so that its bottom is on the reader's left (/Rotate 90).
    const fromBottom = geometry && geometry.toViewportPoint(x, y)[0] < geometry.toViewportPoint(x, y + height)[0] - 1;
    return { x, y: y + (fromBottom ? f0 : 1 - f1) * height, width, height: Math.min(height, span) };
  }
  const span = Math.max(height * 0.35, (f1 - f0) * width);
  // Hebrew and Arabic begin at the right.
  if (rtl) return { x: Math.max(x, x + (1 - f0) * width - span), y, width: Math.min((1 - f0) * width, span), height };
  const left = x + f0 * width;
  return { x: left, y, width: Math.min(x + width - left, span), height };
}

/**
 * Room at an estimated edge, in ems. On 14,000 words of real documents the estimate is a fifth of an em out at the
 * median and three quarters at the 95th percentile, less near the ends of the run: a little of the next letter lit
 * reads as a loose pen, a letter cut off as a wrong quote.
 */
const slack = (ems: number) => Math.min(0.6, 0.2 + 0.05 * ems);

/** The quoted part of its run, by estimate and never too tight; the run itself when all of it is quoted. */
export function quotedPart(rect: QuoteRect, geometry?: PageGeometry): PdfRect {
  const { part, x, y, width, height } = rect;
  if (!part) return { x, y, width, height };
  const r = subRectForSlice(rect, part.from, part.to, part.text, geometry);
  const tall = height > width * 1.5;
  const em = Math.max(1, tall ? width : height);
  const [lo, hi, a, b] = tall ? [y, y + height, r.y, r.y + r.height] : [x, x + width, r.x, r.x + r.width];
  const out = (gap: number) => (gap <= 0 ? 0 : slack(gap / em) * em);
  const from = Math.max(lo, a - out(a - lo));
  const to = Math.min(hi, b + out(hi - b));
  return tall ? { x, y: from, width, height: to - from } : { x: from, y, width: to - from, height };
}

/** Without its spaces, a ligature as its letters: pdf.js spells one out where the extractor may not. */
export const squeezed = (s: string) => s.normalize("NFKC").replace(/\s+/g, "");

/** A page's text, squeezed, and where the characters `first` to `last` of it are, a box for each part they are in. */
export interface Letters {
  text: string;
  boxes: (first: number, last: number) => PdfRect[] | null;
}

/** The letters of `parts`, each a stretch of text that `boxOf` can box a piece of. */
export function lettersOf<T>(parts: ReadonlyArray<readonly [T, string]>, boxOf: (part: T, first: number, end: number) => PdfRect | null): Letters {
  let text = "";
  const at: Array<readonly [T, number]> = [];
  for (const [part, str] of parts) {
    for (let i = 0; i < str.length; i += 1) {
      for (const unit of squeezed(str[i]!)) {
        text += unit;
        at.push([part, i]);
      }
    }
  }
  const boxes = (first: number, last: number) => {
    const out: PdfRect[] = [];
    for (let i = first; i <= last; ) {
      const [part, from] = at[i]!;
      let end = from;
      for (; i <= last && at[i]![0] === part; i += 1) end = at[i]![1] + 1;
      const box = boxOf(part, from, end);
      if (!box || box.width <= 0 || box.height <= 0) return null;
      out.push(box);
    }
    return out;
  };
  return { text, boxes };
}

const middle = (from: number, size: number) => from + size / 2;

/**
 * The words `needle` of a run, as tall as the run. Looked for by place and not by count: of the same words elsewhere
 * on the page, the nearest to the estimate `near` are the ones meant. Null when they are not there.
 */
function wordsInRun(letters: Letters, run: PdfRect, near: PdfRect, needle: string): PdfRect | null {
  const across = run.width >= run.height;
  let [best, least] = [null as PdfRect | null, Infinity];
  for (let i = needle ? letters.text.indexOf(needle) : -1; i >= 0; i = letters.text.indexOf(needle, i + 1)) {
    const box = unionRect(letters.boxes(i, i + needle.length - 1) ?? []);
    if (!box) continue;
    const [dx, dy] = [Math.abs(middle(box.x, box.width) - middle(near.x, near.width)), Math.abs(middle(box.y, box.height) - middle(near.y, near.height))];
    // On this line, and along it no further out than an estimate can be.
    const [off, along] = across ? [dy / run.height, dx / run.height] : [dx / run.width, dy / run.width];
    if (off > 0.6 || along > 4 || along >= least) continue;
    [best, least] = [box, along];
  }
  if (!best) return null;
  return across ? { ...best, y: run.y, height: run.height } : { ...best, x: run.x, width: run.width };
}

/** The quoted part of a run where its letters are, looked for near `near`; null when they are not found there. */
export function measuredPart(rect: QuoteRect, near: PdfRect, letters: Letters): PdfRect | null {
  return rect.part ? wordsInRun(letters, rect, near, squeezed(rect.part.text.slice(rect.part.from, rect.part.to))) : null;
}

/** A page's letters for `measuredPart`; null when pdf.js cannot read it. */
export async function pageLetters(path: string, page: number): Promise<Letters | null> {
  try {
    return lettersOf(placedItems(await pageTextContent(path, page)), (box, first, end) => box(first, end));
  } catch {
    return null;
  }
}

/** The same for a page's rects, for what is written and not drawn: where the letters are (60.0), else by estimate, which is all that `measured: false` takes. A page that cannot be read keeps its lines. */
export async function quotedParts(path: string, page: number, rects: readonly QuoteRect[], measured = true): Promise<PdfRect[]> {
  if (!rects.some((r) => r.part)) return rects.map((r) => quotedPart(r));
  const [geometry, letters] = await Promise.all([getPageGeometry(path, page).catch(() => undefined), measured ? pageLetters(path, page) : null]);
  return rects.map((r) => {
    const near = quotedPart(r, geometry);
    return (letters && measuredPart(r, near, letters)) ?? near;
  });
}

/**
 * The boxes of one line as one (56.0). A line set justified is a box a word, and a mark on it looked broken into
 * pills. Never over the gap between two columns or two cells: wider than a space, or the next box begins where half
 * the lines have one. In the order the words are read, and of a turned page as they are.
 */
export function joinedLines(rects: readonly PdfRect[]): PdfRect[] {
  const middle = (r: PdfRect) => r.y + r.height / 2;
  const turned = (r: PdfRect) => r.height > r.width * 6;
  const off = (a: PdfRect, b: PdfRect) => Math.abs(middle(a) - middle(b)) > Math.max(a.height, b.height) * 0.35;
  const lines = rects.filter((r, i) => i === 0 || off(rects[i - 1]!, r)).length;
  const out: PdfRect[] = [];
  for (const r of rects) {
    const last = out[out.length - 1];
    const h = last ? Math.max(last.height, r.height) : 0;
    const gap = last ? Math.max(r.x - last.x - last.width, last.x - r.x - r.width) : 0;
    const apart = !last || off(last, r) || gap >= h * 0.95 || turned(last) || turned(r);
    const column = () => rects.filter((o) => Math.abs(o.x - r.x) < h * 0.1 && off(o, r)).length >= Math.max(2, (lines - 1) / 2);
    if (apart || (gap >= h * 0.6 && column())) {
      out.push(r);
      continue;
    }
    const [x, y] = [Math.min(last.x, r.x), Math.min(last.y, r.y)];
    out[out.length - 1] = { x, y, width: Math.max(last.x + last.width, r.x + r.width) - x, height: Math.max(last.y + last.height, r.y + r.height) - y };
  }
  return out;
}
