/**
 * Marks in a new version of their document (55.0).
 *
 * A mark's rectangle belongs to the version it was drawn on. When the file is
 * written again, its words are looked for in the whole document, and it moves
 * to them only when they are surely the same ones. A mark on the wrong
 * sentence is worse than one that says it is lost, so in doubt it stays where
 * it was and is drawn as unplaced.
 *
 * Surely means: their page is there as it was, or the words around them are the
 * same (both kept in `around` while the version they were in is open, as it is
 * gone afterwards), or they are long enough to be nobody else's and the
 * document has them once. A box on a figure stays where the same page is drawn
 * the same inside it (57.0).
 */
import { docCache } from "../lib/doc-cache";
import { ocrStandsInForTextLayer } from "../lib/doc-text";
import { getMarks, marksComplete, MAX_MARK_TEXT, noteContexts, placeMarks, redrawMarks, type Mark, type MarkContext } from "../lib/mark-store";
import { cachedOcrPage } from "../lib/ocr/ocr-service";
import { figureRuns } from "../lib/ocr/figure-text";
import { getPageGeometry, pageTextItems, regionPicture } from "../lib/pdf";
import { chainedRanges, foldedText, foldWords, quoteWeight, rangesAt, unionRect, type RunRange } from "../lib/quote-locate";
import { joinedLines, measuredPart, pageLetters, subRectForSlice } from "../lib/quote-rect";
import type { LoadedDocument, PdfRect, TextItemRect } from "../lib/types";
import { misreadPlace } from "./mark-misread";

/** Folded characters kept on each side of a mark's words. */
const CONTEXT = 40;
/** The least that must agree around them, where the page has that much. */
const MIN_AGREE = 12;
/** And on each side, for words there are more than once: a clause's usual ending is shorter. */
const MIN_AGREE_REPEATED = 24;
/** Words lighter than this (about four, or ten Chinese characters) are found by what is around them only. */
const LONG = 20;
/** Lines that begin or end at one place down the page, for it to be a column's edge. */
const COLUMN_EDGE = 4;
/** A mark from before 55.0 kept no more of its words than 500, one back from an export before 57.0 than 300: its rectangles go on where they stop. */
const CUT_AT = new Set([300, 500, MAX_MARK_TEXT]);
/** Whether a mark's words stop before the mark does: what the rest of it said is not known. */
const isCut = (mark: Mark) => CUT_AT.has(mark.text.length);
/** Past this many the words say nothing about the place. */
const MAX_PLACES_LOOKED_AT = 2_000;
/** Of the same words on one page, this many are told apart by the mark's rectangle. */
const MAX_ON_PAGE = 200;
/** Pages either way on which words set in columns are put together from the layout: a slow search. */
const LAYOUT_PAGES = 3;
/** The runs of a longer document are cut out of the file page by page: its words come from the text already read. */
const RUNS_PAGE_LIMIT = 1_000;
const READ_AT_ONCE = 4;

/** The document's words as one folded text. */
interface Book {
  path: string;
  stamp: string;
  text: string;
  /** Where each page starts in it, and where the last one ends. */
  starts: number[];
  pages: Array<string | null>;
  /** Each page's runs and where they stand, as one number; null for a page with next to no words. */
  prints: Array<string | null>;
  /** Pages whose words are not read yet: a scan OCR has still to get to. */
  unread: number;
}

let book: Book | null = null;
/** Marks looked for in vain, and in how many read pages: not looked for again until there are more. */
let tried: { path: string; stamp: string; at: Map<string, number> } | null = null;

/** The page's runs without asking OCR to read it; null while it has none. */
async function runsOf(path: string, page: number): Promise<TextItemRect[] | null> {
  const recognised = () => {
    const items = cachedOcrPage(path, page)?.items;
    return items && items.length > 0 ? items : null;
  };
  if (docCache.get(path)?.kind === "image") return recognised();
  const items = await pageTextItems(path, page);
  if (items.length > 0 && !ocrStandsInForTextLayer(path, page)) return [...items, ...figureRuns(path, page)];
  return recognised() ?? (items.length > 0 ? items : null);
}

/** A page with fewer characters than this looks like others. */
const MIN_PRINT_CHARS = 80;

/** `view`: the visible page, which a mark is measured from. The same words in a page cropped anew are not where they were on it. */
function printOf(items: readonly TextItemRect[], view: readonly number[]): string | null {
  let [a, b, chars] = [0x811c9dc5, 0x9e3779b9, 0];
  const add = (n: number) => {
    a = Math.imul(a ^ n, 0x01000193);
    b = Math.imul(b ^ n, 0x85ebca6b) ^ (b >>> 13);
  };
  for (const edge of view) add(Math.round(edge));
  for (const { text, rect } of items) {
    for (let i = 0; i < text.length; i += 1) add(text.charCodeAt(i));
    for (const n of [rect.x, rect.y, rect.width, rect.height]) add(Math.round(n));
    chars += text.length;
  }
  return chars < MIN_PRINT_CHARS ? null : `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

async function readBook(doc: LoadedDocument, live: () => boolean): Promise<Book | null> {
  const stamp = doc.stamp ?? "";
  const known = book && book.path === doc.path && book.stamp === stamp ? book : null;
  if (known && (known.unread === 0 || !known.pages.some((p, i) => p === null && cachedOcrPage(doc.path, i + 1)))) return known;
  const pages: Array<string | null> = known?.pages.slice() ?? new Array<string | null>(doc.totalPages).fill(null);
  const prints: Array<string | null> = known?.prints.slice() ?? new Array<string | null>(doc.totalPages).fill(null);
  if (doc.totalPages > RUNS_PAGE_LIMIT) for (const p of doc.pages) pages[p.page - 1] = foldWords(p.text) || null;
  else {
    const missing = pages.flatMap((p, i) => (p === null ? [i + 1] : []));
    const reader = async () => {
      for (let page = missing.shift(); page !== undefined && live(); page = missing.shift()) {
        const items = await runsOf(doc.path, page);
        pages[page - 1] = items && foldedText(items);
        // Without what OCR read in its figures: that comes later.
        const figures = figureRuns(doc.path, page).length;
        prints[page - 1] = items && printOf(figures > 0 ? items.slice(0, -figures) : items, (await getPageGeometry(doc.path, page)).view);
      }
    };
    await Promise.all(Array.from({ length: READ_AT_ONCE }, reader));
  }
  if (!live()) return null;
  const starts = [0];
  for (const p of pages) starts.push(starts[starts.length - 1]! + (p?.length ?? 0));
  book = { path: doc.path, stamp, pages, prints, starts, text: pages.join(""), unread: pages.filter((p) => p === null).length };
  return book;
}

/** Let go of the document's words: it is closed, or OCR read it anew. */
export function forgetBook(path: string): void {
  if (book?.path === path) book = null;
  if (tried?.path === path) tried = null;
}

function occurrences(text: string, needle: string): number[] {
  const out: number[] = [];
  for (let at = text.indexOf(needle); at >= 0 && out.length <= MAX_PLACES_LOOKED_AT; at = text.indexOf(needle, at + needle.length)) out.push(at);
  return out;
}

function sharedEnd(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1;
  return n;
}

function sharedStart(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

/** One side of it may have been edited, unless there are, or were, the same words elsewhere: then both have to agree. */
const AGREED = 0.5;
const UNTOUCHED = 0.9;

/** How much of what stood around the mark stands around `[at, at + length)`, from 0 to 1; 0 when it is too little to go by. */
function agreement(text: string, at: number, length: number, around: Pick<MarkContext, "before" | "after">, many: boolean): number {
  const [left, right] = [text.slice(Math.max(0, at - CONTEXT), at), text.slice(at + length, at + length + CONTEXT)];
  const [before, after] = [sharedEnd(left, around.before), sharedStart(right, around.after)];
  if (before + after < MIN_AGREE) return 0;
  // A side cut short is the document's start or end, and has to be that still.
  const holds = (n: number, was: string, now: string) => (was.length < CONTEXT ? was === now : n >= MIN_AGREE_REPEATED);
  if (many && !(holds(before, around.before, left) && holds(after, around.after, right))) return 0;
  return (before + after) / (around.before.length + around.after.length);
}

function contextOf(text: string, at: number, length: number, all: readonly number[]): Omit<MarkContext, "page"> {
  const around = { before: text.slice(Math.max(0, at - CONTEXT), at), after: text.slice(at + length, at + length + CONTEXT) };
  // Next to the same words again, as in a column of zeros, one more put in cannot be told from it.
  const needle = text.slice(at, at + length);
  const besideItself = text.startsWith(needle, at + length) || text.slice(Math.max(0, at - length), at) === needle;
  const twin = besideItself || all.some((o) => o !== at && agreement(text, o, length, around, true) >= AGREED);
  return { ...around, ...(all.length > 1 ? { many: true as const } : {}), ...(twin ? { twin: true as const } : {}) };
}

/** Digits with the sign before them: folding drops a dash, and "-5%" is not "5%", nor "-$5" "$5". About 5% is not 5% either. */
const numbers = (text: string) => (text.normalize("NFKC").replace(/[\s\p{Sc}]+/gu, "").replace(/[\u2010-\u2015\u2212]/g, "-").match(/[-~]?\d/g) ?? []).join("");

/**
 * What is set right against a run on the side `step` goes, in runs of their own: a digit or a sign put in later often
 * is, and last in the file. A footnote's number, raised and small, is not of the word.
 */
function besideRun(items: readonly TextItemRect[], item: number, step: 1 | -1): string {
  let [out, near] = ["", items[item]!];
  for (let n = 0; n < 40; n += 1) {
    const { x, y, width, height } = near.rect;
    const slack = height * 0.15;
    const next = items.find(
      ({ rect: r, text }) =>
        text && Math.abs(r.y - y) <= slack && Math.abs(r.height - height) <= slack && r.width > 0 && Math.abs(step > 0 ? r.x - x - width : x - r.x - r.width) <= slack,
    );
    if (!next || next === near) break;
    const text = next.text.normalize("NFC");
    out = step > 0 ? out + text : text + out;
    if (/\s/.test(text)) break;
    near = next;
  }
  return out;
}

/** Scripts that part their words with spaces: in the others there is always a letter right beside. */
const LETTER = "[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\d]";
const DASH = "\\-\\u2010-\\u2015\\u2212";
/** The rest of the word, or the amount, that the words found begin and end in the middle of. */
const JOINED = {
  word: [new RegExp(`(?:${LETTER}+[-\\u2010\\u2011]?)+$`, "u"), new RegExp(`^(?:[-\\u2010\\u2011'\\u2019]?${LETTER}+)+`, "u")],
  number: [new RegExp(`(?:${LETTER}+[.,${DASH}]?)+$`, "u"), new RegExp(`^(?:[.,${DASH}]?${LETTER}+| \\d{3}(?!\\d)|[%\\u2030])+`, "u")],
};
const isLetter = new RegExp(LETTER, "u");
const WORDY = /[\p{L}\p{N}]/u;
/** "— 7": a dash that stands apart is no sign of the number, nor among the words found. */
const LEADING_DASH = new RegExp(`^(?:[${DASH}]\\s+)+`, "u");
const isSigned = new RegExp(`(?:^|[^\\p{L}\\p{N}])[${DASH}]\\p{Sc}?$`, "u");

/**
 * Whether the words found are the mark's to the letter, and whole: "5" is not the start of "50", nor "eligible" the end
 * of "ineligible". A mark that began inside a word is known by the rest of it, kept with what stood around.
 */
function sameWords(items: readonly TextItemRect[], ranges: readonly RunRange[], mark: Mark): boolean {
  const textOf = (r: RunRange) => items[r.item]!.text.normalize("NFC");
  const [first, last] = [ranges[0], ranges[ranges.length - 1]];
  if (!first || !last) return false;
  // With the runs of nothing but signs between them: "10", "-", "13".
  const words = ranges
    .map((r, i) => {
      const between = i > 0 ? items.slice(ranges[i - 1]!.item + 1, r.item).map((it) => it.text) : [];
      return (between.some((t) => WORDY.test(t)) ? "" : between.join("")) + textOf(r).slice(r.from, r.to);
    })
    .join("");
  const before = besideRun(items, first.item, -1) + textOf(first).slice(0, first.from);
  const after = textOf(last).slice(last.to) + besideRun(items, last.item, 1);
  const signed = /^\p{Sc}?\d/u.test(words) && isSigned.test(before);
  if (numbers((signed ? "-" : "") + words) !== numbers(mark.text.replace(LEADING_DASH, ""))) return false;
  if (/^\d/.test(words) && /\d[.,]?$/.test(before)) return false;
  if (/\d$/.test(words) && /^[.,]?\d/.test(after)) return false;
  const rest = (side: 0 | 1, edge: string, text: string) =>
    isLetter.test(edge) ? foldWords(JOINED[/\d/.test(edge) ? "number" : "word"][side]!.exec(text)?.[0] ?? "") : "";
  const [head, tail] = [rest(0, words[0]!, before), rest(1, words.slice(-1), after)];
  const cutLong = !mark.around && isCut(mark);
  return (!head || Boolean(mark.around?.before.endsWith(head.slice(-CONTEXT)))) && (!tail || cutLong || Boolean(mark.around?.after.startsWith(tail.slice(0, CONTEXT))));
}

/** The page's columns begin, or end, where many of its lines do: what is over the gap from there is of the next one (56.0). */
function columnsOf(boxes: readonly PdfRect[]) {
  const edge = (x: number, of: (r: PdfRect) => number) => boxes.filter((o) => Math.abs(of(o) - x) <= 1).length >= COLUMN_EDGE;
  return { begins: (r: PdfRect) => edge(r.x, (o) => o.x), ends: (r: PdfRect) => edge(r.x + r.width, (o) => o.x + o.width) };
}

/**
 * Whether words put together from the layout follow each other on the page, nothing passed over: "not" set between two
 * of the lines is another sentence.
 */
function readsOn(items: readonly TextItemRect[], ranges: readonly RunRange[]): boolean {
  const box = (i: number) => items[i]!.layout ?? items[i]!.rect;
  const mid = (r: PdfRect) => r.y + r.height / 2;
  const chain = new Set(ranges.map((r) => r.item));
  const others = items.flatMap((it, i) => (chain.has(i) || !it.text.trim() ? [] : [box(i)]));
  const { begins, ends } = columnsOf(items.map((_, i) => box(i)));
  return ranges.slice(1).every((range, i) => {
    const [a, b] = [box(ranges[i]!.item), box(range.item)];
    const h = Math.max(a.height, b.height);
    const on = (r: PdfRect, line: PdfRect) => Math.abs(mid(r) - mid(line)) < h / 2;
    const [endA, endB] = [a.x + a.width, b.x + b.width];
    if (on(a, b)) return b.x > a.x && b.x - endA < 2 * h && !others.some((o) => on(o, a) && o.x >= a.x && o.x < b.x);
    if (mid(b) > mid(a) || mid(a) - mid(b) > 4 * h || b.x > endA) return false;
    const [left, right] = [Math.min(a.x, b.x), Math.max(endA, endB)];
    return !others.some(
      (o) =>
        (on(o, a) && o.x >= a.x && o.x - endA < 2 * h && !(o.x >= endB && begins(o))) ||
        (on(o, b) && o.x < b.x && b.x - o.x - o.width < 2 * h && !(begins(b) && ends(o))) ||
        (!on(o, a) && !on(o, b) && mid(o) < mid(a) && mid(o) > mid(b) && o.x < right && o.x + o.width > left),
    );
  });
}

/**
 * What stands on the page among runs that follow each other in the file: a "not" put between them may be the last
 * thing in it. From one column to the next there is no telling, and no line between.
 */
function amongRuns(items: readonly TextItemRect[], ranges: readonly RunRange[]): string {
  const mid = (r: PdfRect) => r.y + r.height / 2;
  // Those between them in the file too are only signs: letters there would have kept the words from being found.
  const [first, last] = [ranges[0]!.item, ranges[ranges.length - 1]!.item];
  if (first === last) return "";
  const others = items.filter((it, i) => (i < first || i > last) && WORDY.test(it.text));
  const { begins, ends } = columnsOf(items.map((it) => it.rect));
  const seen = new Set<TextItemRect>();
  for (const [i, range] of ranges.slice(1).entries()) {
    const [a, b] = [items[ranges[i]!.item]!.rect, items[range.item]!.rect];
    const h = Math.max(a.height, b.height);
    // A turned page's lines stand upright: what is beside them is not told from what is above.
    if (h > 1.5 * Math.max(a.width, b.width)) continue;
    const on = (r: PdfRect, line: PdfRect) => Math.abs(mid(r) - mid(line)) < h / 2;
    const [endA, endB, slack] = [a.x + a.width, b.x + b.width, h / 4];
    const oneLine = on(a, b);
    if (!oneLine && (mid(b) > mid(a) || mid(a) - mid(b) > 4 * h || (b.x > endA && begins(b)))) continue;
    for (const it of others) {
      const o = it.rect;
      const inside = oneLine
        ? on(o, a) && o.x >= endA - slack && o.x + o.width <= b.x + slack
        : (on(o, a) && o.x >= endA - slack && o.x - endA < h * 0.8) ||
          (on(o, b) && o.x + o.width <= b.x + slack && b.x - o.x - o.width < h * 0.8) ||
          (!on(o, a) && !on(o, b) && mid(o) < mid(a) && mid(o) > mid(b) && o.x < Math.max(endA, endB) && o.x + o.width > Math.min(a.x, b.x));
      const nextColumn = !oneLine && (on(o, b) ? begins(b) && ends(o) : begins(o) && (on(o, a) || o.x > endB));
      if (inside && !nextColumn) seen.add(it);
    }
  }
  return [...seen].map((it) => foldWords(it.text)).join(" ").slice(0, 200);
}

/**
 * Whether the words go from a line to the start of the next past another that stands right under theirs, as the
 * signatures of two parties side by side do (56.0): "Ltd. Authorised by" is of one of them, and read across of both.
 * Words that have the line's beginning too are a table's, read row by row.
 */
function crossesOver(items: readonly TextItemRect[], ranges: readonly RunRange[]): boolean {
  const mid = (r: PdfRect) => r.y + r.height / 2;
  const found = new Set(ranges.map((r) => items[r.item]!.rect));
  return ranges.slice(1).some((range, i) => {
    const [a, b] = [items[ranges[i]!.item]!.rect, items[range.item]!.rect];
    const h = Math.max(a.height, b.height);
    const line = (of: PdfRect) => items.flatMap(({ rect: r, text }) => (text.trim() && Math.abs(mid(r) - mid(of)) < h / 2 ? [r] : []));
    if (mid(a) - mid(b) < h / 2 || mid(a) - mid(b) > 4 * h || b.x + b.width > a.x) return false;
    // Where the other one starts, after a gap no space between two words has.
    const starts = (r: PdfRect, among: PdfRect[], gap: number) => among.some((o) => o.x < r.x) && among.every((o) => o === r || o.x >= r.x || r.x - o.x - o.width >= gap);
    const [over, under] = [line(a), line(b)];
    return under.some((c) => c.x > b.x && starts(c, under, 2 * h) && over.some((o) => o.x <= a.x && Math.abs(o.x - c.x) < 2 && starts(o, over, h / 2) && !over.some((l) => l.x < o.x && found.has(l))));
  });
}

/** Whether these are lines set as the mark's were: each as far to the side of the first. */
function sameShape(mark: Mark, rects: readonly PdfRect[]): boolean {
  const was: PdfRect[] = [];
  for (const r of mark.rects) {
    const prev = was[was.length - 1];
    if (prev && Math.abs(prev.y + prev.height / 2 - r.y - r.height / 2) < prev.height * 0.35) was[was.length - 1] = unionRect([prev, r])!;
    else was.push(r);
  }
  return was.length === rects.length && rects.every((r, i) => Math.abs(r.x - rects[0]!.x - was[i]!.x + was[0]!.x) < 2 * r.height);
}

/** The words' own rectangles, one a line, measured as a mark's are: from the visible page's top left. By estimate alone when not `measured`. */
async function rectsOf(path: string, page: number, items: readonly TextItemRect[], ranges: readonly RunRange[], measured = true): Promise<PdfRect[]> {
  const [geometry, letters] = await Promise.all([getPageGeometry(path, page), measured ? pageLetters(path, page) : null]);
  const [left, , , top] = geometry.view;
  const out: PdfRect[] = [];
  for (const { item, from, to } of ranges) {
    const run = items[item]!;
    const text = run.text.normalize("NFC");
    const near = subRectForSlice(run.rect, from, to, text, geometry);
    const r = (letters && measuredPart({ ...run.rect, part: { text, from, to } }, near, letters)) ?? near;
    const rect = { x: r.x - left, y: top - r.y - r.height, width: r.width, height: r.height };
    const prev = out[out.length - 1];
    const oneLine = prev && Math.abs(prev.y + prev.height / 2 - rect.y - rect.height / 2) < Math.max(prev.height, rect.height) * 0.35;
    const gap = prev ? rect.x - prev.x - prev.width : 0;
    if (prev && oneLine && gap > -rect.height && gap < rect.height) out[out.length - 1] = unionRect([prev, rect])!;
    else out.push(rect);
  }
  return out;
}

/** Whether `rects` lie within the mark's own, give or take a letter. */
function inPlace(mark: Mark, rects: readonly PdfRect[]): boolean {
  if (rects.length === 0) return false;
  const [was, now] = [unionRect(mark.rects)!, unionRect(rects)!];
  const within = rects.every((r) =>
    mark.rects.some((m) => {
      const cy = r.y + r.height / 2;
      return cy > m.y && cy < m.y + m.height && r.x > m.x - r.height && r.x + r.width < m.x + m.width + r.height;
    }),
  );
  return within && (mark.kind === "region" || isCut(mark) || was.height < now.height + rects[0]!.height);
}

/**
 * A region follows the words read in it when they fill it: how far they were from its edge is not known, nor
 * whether a figure beside them is the same.
 */
function regionAround(mark: Mark, rects: readonly PdfRect[]): PdfRect[] | null {
  const [was, now] = [unionRect(mark.rects), unionRect(rects)];
  if (!was || !now || now.width > was.width || now.height > was.height || now.height < was.height * 0.7 || now.width < was.width * 0.7) return null;
  const x = now.x >= was.x && now.x + now.width <= was.x + was.width ? was.x : now.x - (was.width - now.width) / 2;
  return [{ x: Math.max(0, x), y: Math.max(0, now.y - (was.height - now.height) / 2), width: was.width, height: was.height }];
}

interface Spot {
  page: number;
  rects: PdfRect[];
  /** Where in the book; -1 for words the layout put together. */
  at: number;
}

class Search {
  private readonly runs = new Map<number, Promise<TextItemRect[]>>();
  private readonly found = new Map<string, number[]>();
  private readonly path: string;
  private readonly book: Book;
  constructor(path: string, read: Book) {
    this.path = path;
    this.book = read;
  }

  all(needle: string): number[] {
    let hit = this.found.get(needle);
    if (!hit) this.found.set(needle, (hit = occurrences(this.book.text, needle)));
    return hit;
  }

  private items(page: number): Promise<TextItemRect[]> {
    let hit = this.runs.get(page);
    if (!hit) this.runs.set(page, (hit = runsOf(this.path, page).then((items) => items ?? [])));
    return hit;
  }

  pageAt(at: number): number {
    const { starts } = this.book;
    let [lo, hi] = [0, starts.length - 1];
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (starts[mid]! <= at) lo = mid;
      else hi = mid;
    }
    return lo + 1;
  }

  /** The runs the words at `at` are in; null when they run over a page's end. */
  private async runsAt(needle: string, at: number) {
    const page = this.pageAt(at);
    const [start, end] = [this.book.starts[page - 1]!, this.book.starts[page]!];
    if (at + needle.length > end) return null;
    const items = await this.items(page);
    const here = occurrences(foldedText(items), needle);
    const inBook = occurrences(this.book.text.slice(start, end), needle);
    const from = here[inBook.indexOf(at - start)];
    return from === undefined || here.length !== inBook.length ? null : { page, items, ranges: rangesAt(items, from, from + needle.length) };
  }

  /** Which of the words at `places` the mark is on: where they are, else by estimate, as one made before 60.0 may be beside them. */
  private async under(mark: Mark, needle: string, places: readonly number[]): Promise<number[]> {
    for (const measured of [true, false]) {
      const on: number[] = [];
      for (const at of places) {
        const runs = await this.runsAt(needle, at);
        if (runs && inPlace(mark, await rectsOf(this.path, runs.page, runs.items, runs.ranges, measured))) on.push(at);
      }
      if (on.length > 0) return on;
    }
    return [];
  }

  /** The place itself, or null when the words there are not the mark's own. */
  async spot(mark: Mark, needle: string, at: number): Promise<Spot | null> {
    const runs = await this.runsAt(needle, at);
    if (!runs || !sameWords(runs.items, runs.ranges, mark) || amongRuns(runs.items, runs.ranges) !== (mark.around?.among ?? "")) return null;
    const rects = await rectsOf(this.path, runs.page, runs.items, runs.ranges);
    return crossesOver(runs.items, runs.ranges) && !sameShape(mark, rects) ? null : { page: runs.page, rects, at };
  }

  /** On a page OCR read, the words with a letter misread; not before every page is read, as another may have them right. */
  private async misread(mark: Mark, needle: string): Promise<Spot | null> {
    const unread = this.book.pages.some((p, i) => p === null && !cachedOcrPage(this.path, i + 1));
    const place = unread ? null : misreadPlace(mark.text, needle, this.book.text);
    if (!place) return null;
    const page = this.pageAt(place.from);
    const start = this.book.starts[page - 1]!;
    const items = await this.items(page);
    if (items !== cachedOcrPage(this.path, page)?.items || place.to > this.book.starts[page]! || foldedText(items).length !== this.book.starts[page]! - start) return null;
    const ranges = rangesAt(items, place.from - start, place.to - start);
    if (!sameWords(items, ranges, mark) || amongRuns(items, ranges) !== (mark.around?.among ?? "") || crossesOver(items, ranges)) return null;
    return { page, rects: await rectsOf(this.path, page, items, ranges), at: -1 };
  }

  async byLayout(mark: Mark, needle: string): Promise<Spot | null> {
    const out: Spot[] = [];
    for (let page = Math.max(1, mark.page - LAYOUT_PAGES); page <= Math.min(this.book.pages.length, mark.page + LAYOUT_PAGES); page += 1) {
      const items = await this.items(page);
      for (const ranges of chainedRanges(items, needle)) {
        if (!sameWords(items, ranges, mark) || !readsOn(items, ranges)) continue;
        const rects = await rectsOf(this.path, page, items, ranges);
        if (!crossesOver(items, ranges) || sameShape(mark, rects)) out.push({ page, rects, at: -1 });
      }
      if (out.length > 1) return null;
    }
    return out[0] ?? null;
  }

  async placeOf(mark: Mark, needle: string, doubled: boolean): Promise<Spot | null> {
    const { around } = mark;
    const { prints, text } = this.book;
    // Its page is there as it was, the same word in every row included. Of a box's figure the words say nothing.
    if (mark.kind !== "region" && around?.page && prints.indexOf(around.page) >= 0 && prints.indexOf(around.page) === prints.lastIndexOf(around.page)) {
      return { page: prints.indexOf(around.page) + 1, rects: mark.rects, at: -1 };
    }
    if (around?.picture) {
      const page = around.page
        ? prints.indexOf(around.page) === prints.lastIndexOf(around.page) ? prints.indexOf(around.page) + 1 : 0
        : around.of === prints.length && !prints[mark.page - 1] ? mark.page : 0;
      if (page > 0 && (await this.picture({ ...mark, page })) === around.picture) return { page, rects: mark.rects, at: -1 };
    }
    const all = needle ? this.all(needle) : [];
    if (!needle || all.length > MAX_PLACES_LOOKED_AT) return null;
    if (around && !around.twin) {
      const near = all.map((at) => ({ at, agreed: agreement(text, at, needle.length, around, Boolean(around.many) || all.length > 1) })).filter((n) => n.agreed >= AGREED);
      const untouched = near.filter((n) => n.agreed >= UNTOUCHED);
      const one = near.length === 1 ? near : untouched;
      if (one.length === 1) return this.spot(mark, needle, one[0]!.at);
      if (near.length > 0) return null;
    }
    if (around?.many || doubled || all.length > 1) return null;
    const spot = all.length === 1 ? await this.spot(mark, needle, all[0]!) : quoteWeight(needle) >= LONG ? ((await this.byLayout(mark, needle)) ?? (await this.misread(mark, needle))) : null;
    if (!spot || (spot.page === mark.page && (inPlace(mark, spot.rects) || (await this.under(mark, needle, all)).length > 0))) return spot;
    // A scan still being read may have them on another page, and nothing is known of where these stood.
    const unsure = !around && this.book.unread * 2 > this.book.pages.length;
    return quoteWeight(needle) < LONG || unsure ? null : spot;
  }

  /** How the page is drawn inside a box; null when nothing is there, or it could not be drawn. */
  private picture(mark: Mark): Promise<string | null> {
    return regionPicture(this.path, mark.page, mark.rects[0]!).catch(() => null);
  }

  /** What to keep of a box: its figure's look, and the page it is on. */
  async boxContext(mark: Mark, needle: string, known?: number): Promise<MarkContext | null> {
    const words = await this.contextFor(mark, needle, known);
    const picture = await this.picture(mark);
    if (!picture) return words;
    const { prints } = this.book;
    const print = prints[mark.page - 1];
    const page = print ? (prints.indexOf(print) === prints.lastIndexOf(print) ? { page: print } : {}) : { of: prints.length };
    // Its words are not on its page as they were read: they say nothing of its place later either.
    const unknown = { before: "", after: "", ...(needle && this.all(needle).length > 0 ? { many: true as const, twin: true as const } : {}) };
    return { ...(words ?? unknown), picture, ...page };
  }

  /** Whether the mark is on the page's own words, which its print tells of, and not on those OCR read in a figure. */
  private async onOwnWords(mark: Mark): Promise<boolean> {
    const items = await this.items(mark.page);
    const own = items.slice(0, items.length - figureRuns(this.path, mark.page).length);
    const [left, , , top] = (await getPageGeometry(this.path, mark.page)).view;
    // Line by line: a space between two words is on nothing of its own (56.0).
    return joinedLines(mark.rects).every((m) => {
      const over = own.reduce((sum, { rect: r }) => {
        const apart = Math.abs(m.y + m.height / 2 - (top - r.y - r.height / 2));
        return apart > Math.max(m.height, r.height) / 2 ? sum : sum + Math.max(0, Math.min(m.x + m.width, r.x - left + r.width) - Math.max(m.x, r.x - left));
      }, 0);
      return over >= m.width / 2;
    });
  }

  /** What to keep of a mark that is on its words in this version. Null when there is nothing. */
  async contextFor(mark: Mark, needle: string, known?: number): Promise<MarkContext | null> {
    const print = this.book.prints[mark.page - 1];
    const page = print && this.book.prints.indexOf(print) === this.book.prints.lastIndexOf(print) && (await this.onOwnWords(mark)) ? { page: print } : {};
    const all = needle ? this.all(needle) : [];
    const here = known !== undefined ? [known] : all.length > MAX_PLACES_LOOKED_AT ? [] : all.filter((at) => this.pageAt(at) === mark.page);
    let at = here.length === 1 ? here[0] : undefined;
    if (here.length > 1) {
      const under = await this.under(mark, needle, here.slice(0, MAX_ON_PAGE));
      if (under.length === 1) at = under[0];
    }
    if (at !== undefined) {
      const runs = await this.runsAt(needle, at);
      const among = runs && amongRuns(runs.items, runs.ranges);
      return { ...contextOf(this.book.text, at, needle.length, all), ...(among ? { among } : {}), ...page };
    }
    return page.page ? { before: "", after: "", ...(all.length > 0 ? { many: true as const, twin: true as const } : {}), ...page } : null;
  }
}

/**
 * Marks that 55 put a line under their words, back on them (56.0): it read the text of a web page saved as a PDF
 * that much too low. Only one that is not on its words, which stand just its own height above it.
 */
async function raiseMarks(path: string, stamp: string, live: () => boolean, inVain: Map<string, number>): Promise<void> {
  const raised = new Map<string, PdfRect[]>();
  const pages = new Map<number, TextItemRect[]>();
  for (const mark of getMarks(path)) {
    // The reader's own were drawn where they selected; what follows words, or was made from them, is put by the runs.
    if (mark.stamp !== stamp || mark.kind === "region" || !(mark.places || mark.origin === "assistant") || inVain.has(mark.id)) continue;
    inVain.set(mark.id, -1);
    const needle = foldWords(mark.text);
    if (!needle) continue;
    if (!pages.has(mark.page)) pages.set(mark.page, (await runsOf(path, mark.page).catch(() => null)) ?? []);
    if (!live()) return;
    const items = pages.get(mark.page)!;
    const up = mark.rects.map((r) => ({ ...r, y: r.y - r.height }));
    const lies = (rects: readonly PdfRect[], on: readonly PdfRect[]) =>
      rects.every((r) => on.some((o) => Math.abs(r.y - o.y) < r.height * 0.1 && Math.abs(r.height - o.height) < r.height * 0.1 && r.x > o.x - r.height && r.x + r.width < o.x + o.width + r.height));
    let [here, above] = [false, 0];
    for (const at of occurrences(foldedText(items), needle).slice(0, MAX_ON_PAGE)) {
      const words = await rectsOf(path, mark.page, items, rangesAt(items, at, at + needle.length));
      here ||= lies(words, mark.rects);
      above += Number(lies(up, words) && lies(words, up));
    }
    if (!here && above === 1 && up.every((r) => r.y >= 0)) raised.set(mark.id, up);
  }
  if (live()) redrawMarks(path, stamp, raised);
}

const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const BREATHE_MS = 12;

/** Bring the open document's marks to their words, and keep what stands around those already there. */
export async function locateMarks(path: string): Promise<void> {
  const doc = docCache.get(path);
  if (!doc?.stamp || doc.extracting || !marksComplete(path)) return;
  const stamp = doc.stamp;
  const live = () => docCache.get(path)?.stamp === stamp && marksComplete(path);
  if (tried?.path !== path || tried.stamp !== stamp) tried = { path, stamp, at: new Map() };
  const inVain = tried.at;
  await raiseMarks(path, stamp, live, inVain);
  if (!live()) return;
  const pagesRead = () => doc.pages.filter((p) => p.text.length > 0).length;
  const wanted = getMarks(path).filter((m) => (m.stamp !== stamp || !m.around || (m.kind === "region" && !m.around.picture)) && inVain.get(m.id) !== pagesRead());
  if (wanted.length === 0) return;
  const read = await readBook(doc, live);
  if (!read) return;
  const search = new Search(path, read);
  const contextOfMark: Search["contextFor"] = (mark, needle, known) =>
    mark.kind === "region" ? search.boxContext(mark, needle, known) : search.contextFor(mark, needle, known);
  const found = new Map<string, Pick<Mark, "page" | "rects" | "around"> | null>();
  const contexts = new Map<string, MarkContext>();

  // Marks with the same words in different places, and nothing kept of which is which.
  const places = new Map<string, Set<string>>();
  const spotKey = (m: Mark) => `${m.page} ${Math.round(m.rects[0]!.x)} ${Math.round(m.rects[0]!.y)}`;
  const needles = new Map(wanted.map((m) => [m.id, foldWords(m.text)]));
  for (const m of wanted) {
    if (m.stamp === stamp || m.around) continue;
    const needle = needles.get(m.id)!;
    places.set(needle, (places.get(needle) ?? new Set()).add(spotKey(m)));
  }

  let since = performance.now();
  for (const mark of wanted) {
    if (performance.now() - since > BREATHE_MS) {
      await breathe();
      if (!live()) return;
      since = performance.now();
    }
    const needle = needles.get(mark.id)!;
    if (mark.stamp === stamp) {
      const context = await contextOfMark(mark, needle).catch(() => null);
      if (context) contexts.set(mark.id, context);
      if (!context || (mark.kind === "region" && !context.picture)) inVain.set(mark.id, pagesRead());
      continue;
    }
    const spot = await search.placeOf(mark, needle, (places.get(needle)?.size ?? 0) > 1).catch(() => null);
    const stays = spot && (spot.rects === mark.rects || (spot.page === mark.page && inPlace(mark, spot.rects)));
    // Of a cut one only its page can say that it is all there.
    const moved = !spot || (isCut(mark) && spot.rects !== mark.rects) ? null : mark.kind === "region" ? regionAround(mark, spot.rects) : spot.rects;
    const rects = moved && stays ? mark.rects : moved;
    if (!spot || !rects) {
      inVain.set(mark.id, pagesRead());
      found.set(mark.id, null);
      continue;
    }
    const place = { page: spot.page, rects };
    const around = await contextOfMark({ ...mark, ...place }, needle, spot.at >= 0 ? spot.at : undefined).catch(() => null);
    found.set(mark.id, { ...place, ...(around ? { around } : {}) });
  }
  if (!live()) return;
  placeMarks(path, stamp, found, doc.totalPages);
  noteContexts(path, stamp, contexts);
}

export function __resetMarkLocateForTests(): void {
  book = null;
  tried = null;
}
