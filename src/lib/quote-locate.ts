/**
 * Deterministic quote location on a page's text runs, including two-column
 * reading order, bracketed/spaced elisions, inline formatting tags, and
 * cross-page seam quotes.
 */
import { findInDigits, inDigits } from "./quote-numerals";
import type { PdfRect, QuoteRect, TextItemRect } from "./types";

/** Reading-order geometry: an OCR run's upright box on a `/Rotate` page, else its rect (v31). */
const geo = (it: TextItemRect): PdfRect => it.layout ?? it.rect;

export const MIN_QUOTE_CHARS = 6;
export const MAX_QUOTE_ITEMS = 120; // a scanned Chinese line is a run per character (v31.1)

export type LocateOutcome =
  /** `skipped`: for an elided quote, the page's words each ellipsis stands for (v31 R-04). */
  | { status: "located"; items: TextItemRect[]; rects: QuoteRect[]; skipped?: string[] }
  | { status: "absent" }
  | { status: "uncheckable" }
  | { status: "unreadable" };

export interface CrossPageLocated {
  status: "located";
  first: { items: TextItemRect[]; rects: QuoteRect[] };
  second: { items: TextItemRect[]; rects: QuoteRect[] };
}

const DROPPED = /[\s\-\u00AD\u2010\u2011\u2012\u2013\u2014\u2212*#\\|~=]/;
const QUOTE_MARKS = /['"`\u00B4\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u2032\u2033\u300C\u300D\u300E\u300F\uFF02\uFF07«»]/;
const INLINE_HTML_TAG = /<\/?(?:u|s|del|strike|br|sup|sub|b|i|em|strong)\s*\/?>/gi;

function stripInlineHtml(text: string): string {
  return text.replace(INLINE_HTML_TAG, (m) => " ".repeat(m.length));
}

function fold(text: string): { folded: string; source: number[] } {
  const cleaned = stripInlineHtml(text);
  let folded = "";
  const source: number[] = [];
  let offset = 0;
  for (const ch of cleaned) {
    const width = ch.length;
    for (const unit of ch.normalize("NFKC").toLowerCase()) {
      if (DROPPED.test(unit) || QUOTE_MARKS.test(unit)) continue;
      folded += unit;
      // One for each UTF-16 unit, as `folded` is indexed: an emoji is two.
      for (let k = 0; k < unit.length; k += 1) source.push(offset);
    }
    offset += width;
  }
  return { folded, source };
}

interface FoldedPage {
  folded: string;
  itemAt: number[];
  parts: string[];
  runStart: number[];
  runEnd: number[];
  /** Each folded character's offset in its run's text. */
  offAt: number[];
}

const foldedCache = new WeakMap<readonly TextItemRect[], FoldedPage>();

function foldItems(items: readonly TextItemRect[]): FoldedPage {
  const hit = foldedCache.get(items);
  if (hit) return hit;
  let folded = "";
  const itemAt: number[] = [];
  const parts: string[] = [];
  const offAt: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const { folded: part, source } = fold(items[i]!.text.normalize("NFC"));
    parts.push(part);
    folded += part;
    for (let k = 0; k < part.length; k += 1) itemAt.push(i);
    offAt.push(...source);
  }
  const runStart: number[] = [];
  const runEnd: number[] = [];
  for (let c = itemAt.length - 1; c >= 0; c -= 1) runStart[itemAt[c]!] = c;
  for (let c = 0; c < itemAt.length; c += 1) runEnd[itemAt[c]!] = c + 1;
  const entry: FoldedPage = { folded, itemAt, parts, runStart, runEnd, offAt };
  foldedCache.set(items, entry);
  return entry;
}

/** Characters `[from, to)` of one run's text (NFC). */
export interface RunRange {
  item: number;
  from: number;
  to: number;
}

/** Words folded as a quote and a page are before they are compared. */
export const foldWords = (text: string): string => fold(text.normalize("NFC")).folded;

/** A page's words folded, all its runs as one. */
export const foldedText = (items: readonly TextItemRect[]): string => foldItems(items).folded;

/** Where the character at `at` ends: a rare one, or an emoji, is two units long. */
const charEnd = (text: string, at: number) => at + ((text.codePointAt(at) ?? 0) > 0xffff ? 2 : 1);

/** Where `[from, to)` of `foldedText` is, run by run (55.0): the words themselves, not the lines they are on. */
export function rangesAt(items: readonly TextItemRect[], from: number, to: number): RunRange[] {
  const { itemAt, offAt } = foldItems(items);
  const out: RunRange[] = [];
  for (let c = from; c < to; c += 1) {
    const [item, at] = [itemAt[c]!, offAt[c]!];
    const end = charEnd(items[item]!.text.normalize("NFC"), at);
    const last = out[out.length - 1];
    if (last?.item === item) last.to = end;
    else out.push({ item, from: at, to: end });
  }
  return out;
}

/** The same for words that only the page's layout puts together, as in columns set line by line. */
export function chainedRanges(items: readonly TextItemRect[], needle: string): RunRange[][] {
  const page = foldItems(items);
  return chainLocateAll(items, needle).map((ch) => {
    const { start, end } = chainSpan(page, ch, needle);
    return ch.flatMap((run, i) =>
      rangesAt(items, i === 0 ? start : page.runStart[run]!, i === ch.length - 1 ? end : page.runEnd[run]!),
    );
  });
}

/**
 * An ellipsis at either end of a quote marks where it was cut from its
 * sentence, not words to find (v31 B5): "… be required to reimburse the
 * Seller" was "not on the page". Leaving it on hid the clause the cut left
 * out from the check that reads it — `withClaim` reads the passage around.
 */
const EDGE_ELISION = /^\s*\[?\s*(?:…|\.{3,}|⋯)\s*\]?\s*|\s*\[?\s*(?:…|\.{3,}|⋯)\s*\]?\s*$/g;
const trimEdges = (quote: string | null | undefined) => (quote ?? "").replace(EDGE_ELISION, "");

/** Weighted character count: a CJK ideograph carries a word's weight (v31.3/41.0). */
export function quoteWeight(folded: string): number {
  let n = 0;
  for (const c of folded) n += /[\u3400-\u9fff\uac00-\ud7af\u3040-\u30ff]/.test(c) ? 2 : 1;
  return n;
}

export function locateQuote(items: readonly TextItemRect[], quote: string): LocateOutcome {
  if (quoteWeight(fold(trimEdges(quote).normalize("NFC")).folded) < MIN_QUOTE_CHARS) return { status: "uncheckable" };
  if (items.length === 0) return { status: "unreadable" };
  const [first] = locateQuoteAll(items, quote, 1);
  return first ? { status: "located", ...first } : { status: "absent" };
}

type Match = { items: TextItemRect[]; rects: QuoteRect[]; skipped?: string[] };

/** Half a character, or a letter without its accent, is no place to stop. */
const CONTINUES = /^[\p{M}\uDC00-\uDFFF]/u;

/**
 * The rects of `runs`, the first and the last with the characters the quote takes of them (55.0): the folded page
 * from `start` to `end`. Runs are lines, and a quote of six words lit the two lines it began and ended on.
 */
function quoteRects(items: readonly TextItemRect[], page: FoldedPage, runs: readonly number[], start: number, end: number): QuoteRect[] {
  const last = runs.length - 1;
  const known = page.itemAt[start] === runs[0] && page.itemAt[end - 1] === runs[last];
  return runs.map((run, k) => {
    const { rect, text: raw, cut } = items[run]!;
    if (!known || cut || (k > 0 && k < last)) return rect;
    const text = raw.normalize("NFC");
    const from = k === 0 ? page.offAt[start]! : 0;
    let to = k === last ? page.offAt[end - 1]! + 1 : text.length;
    while (to < text.length && CONTINUES.test(text.slice(to))) to += 1;
    return text.slice(0, from).trim() || text.slice(to).trim() ? { ...rect, part: { text, from, to } } : rect;
  });
}

const runsBetween = (first: number, last: number) =>
  Array.from({ length: Math.min(last - first + 1, MAX_QUOTE_ITEMS) }, (_, k) => first + k);

/**
 * Return up to `maxMatches` distinct occurrences of `quote` on the page so
 * repeated short quotes (e.g. `"$5,000"` in two clauses or table rows) can be
 * disambiguated against the claim sentence's surrounding numbers.
 */
export function locateQuoteAll(
  items: readonly TextItemRect[],
  quote: string,
  maxMatches = 6,
): Match[] {
  quote = trimEdges(quote);
  const { folded: needle } = fold(quote.normalize("NFC"));
  if (quoteWeight(needle) < MIN_QUOTE_CHARS || items.length === 0) return [];

  const page = foldItems(items);
  const matches: Match[] = [];
  let from = 0;
  while (matches.length < maxMatches) {
    const at = page.folded.indexOf(needle, from);
    if (at < 0) break;
    const first = page.itemAt[at]!;
    const last = page.itemAt[at + needle.length - 1]!;
    const runs = runsBetween(first, last);
    matches.push({ items: runs.map((i) => items[i]!), rects: quoteRects(items, page, runs, at, at + needle.length) });
    from = at + Math.max(1, needle.length);
  }
  if (matches.length > 0) return matches;

  const chains = chainLocateAll(items, needle, 0, maxMatches);
  for (const ch of chains) {
    const { start, end } = chainSpan(page, ch, needle);
    matches.push({ items: ch.map((i) => items[i]!), rects: quoteRects(items, page, ch, start, end) });
  }
  if (matches.length > 0) return matches;
  const inNumbers = locateInDigits(items, page, needle, maxMatches);
  if (inNumbers.length > 0) return inNumbers;
  // Every elided occurrence, each with what its own ellipses skipped (v31.1):
  // "shall … pay" is "shall not pay" in one clause and "shall promptly pay" in the next.
  return ELISION_DETECT.test(quote) ? locateElided(items, quote, page, maxMatches) : locateUnpunctuated(items, page, needle, maxMatches);
}

/** What parts clauses; between two digits it is part of a figure (1,200, 3.5, 10:30). */
const CLAUSE_MARK = /(?<!\d)[,;:.。、!?]|[,;:.。、!?](?!\d)/g;
const unpunctuated = new WeakMap<FoldedPage, { text: string; at: number[] }>();

/** The quote with a comma for the page's semicolon, or none (58.0): the same words, looked for last. Never a figure's own marks. */
function locateUnpunctuated(items: readonly TextItemRect[], page: FoldedPage, needle: string, maxMatches: number): Match[] {
  const words = needle.replace(CLAUSE_MARK, "");
  if (quoteWeight(words) < MIN_QUOTE_CHARS) return [];
  let bare = unpunctuated.get(page);
  if (!bare) {
    const at: number[] = [];
    let from = 0;
    for (const m of page.folded.matchAll(CLAUSE_MARK)) {
      for (; from < m.index; from += 1) at.push(from);
      from = m.index + 1;
    }
    for (; from < page.folded.length; from += 1) at.push(from);
    unpunctuated.set(page, (bare = { text: at.map((i) => page.folded[i]!).join(""), at }));
  }
  const out: Match[] = [];
  for (let i = bare.text.indexOf(words); i >= 0 && out.length < maxMatches; i = bare.text.indexOf(words, i + words.length)) {
    const [start, end] = [bare.at[i]!, bare.at[i + words.length - 1]! + 1];
    // "5.3" with its point taken off by a line's end is not "53".
    if (/\d/.test(words[0]!) && /[\d.,]/.test(page.folded[start - 1] ?? "")) continue;
    if (/\d$/.test(words) && /^(?:\d|[.,]\d|[%‰])/.test(page.folded.slice(end, end + 2))) continue;
    const runs = runsBetween(page.itemAt[start]!, page.itemAt[end - 1]!);
    out.push({ items: runs.map((k) => items[k]!), rects: quoteRects(items, page, runs, start, end) });
  }
  return out;
}

const digitsOf = new WeakMap<FoldedPage, ReturnType<typeof inDigits>>();

/** The quote with its numbers written the other way (56.0): 36个月 over 三十六个月, 20% over 百分之二十. */
function locateInDigits(items: readonly TextItemRect[], page: FoldedPage, needle: string, maxMatches: number): Match[] {
  const { text } = inDigits(needle);
  if (!/\d/.test(text)) return [];
  let digits = digitsOf.get(page);
  if (!digits) digitsOf.set(page, (digits = inDigits(page.folded)));
  const out: Match[] = [];
  for (let i = findInDigits(digits.text, text, 0); i >= 0 && out.length < maxMatches; i = findInDigits(digits.text, text, i + text.length)) {
    const [start, end] = [digits.at[i]!, digits.end[i + text.length - 1]!];
    const runs = runsBetween(page.itemAt[start]!, page.itemAt[end - 1]!);
    out.push({ items: runs.map((k) => items[k]!), rects: quoteRects(items, page, runs, start, end) });
  }
  return out;
}

const ELISION_DETECT = /\[?\s*(?:…|\.{3,}|⋯|(?:\.\s+){2,}\.)\s*\]?/;
const ELISION_SPLIT = /\s*(?:\[\s*(?:…|\.{3,}|⋯|(?:\.\s+){2,}\.)\s*\]|…|\.{3,}|⋯|(?:\.\s+){2,}\.)\s*/;
const ELISION_MAX_GAP = 600;

interface PartCandidate {
  runs: number[];
  start: number;
  end: number;
}

function validElisionTransition(
  prevLastRun: number,
  nextFirstRun: number,
  usedChain: boolean,
): boolean {
  if (prevLastRun < 0) return true;
  return !usedChain || nextFirstRun >= prevLastRun;
}

/**
 * Where a chained part really starts and ends in the folded page (v31 B6).
 * Until v31 a chain was taken to end where its last run ends, so the next part
 * of an elided quote could not start later on that same line: "Each version
 * will … distinguishing version number." missed whenever the first part wrapped
 * onto the line that carries the second. That was most of the elided misses on
 * `paper-en` and `mpl-2.0`, whose narrow two-column lines wrap every few words.
 */
function chainSpan(page: FoldedPage, ch: readonly number[], needle: string): { start: number; end: number } {
  const head = page.parts[ch[0]!]!;
  let tail = Math.min(head.length, needle.length);
  while (tail > 0 && !needle.startsWith(head.slice(head.length - tail))) tail -= 1;
  const start = (page.runEnd[ch[0]!] ?? 0) - tail;
  if (ch.length < 2) return { start, end: start + needle.length };
  let consumed = tail;
  for (let k = 1; k < ch.length - 1; k += 1) consumed += page.parts[ch[k]!]!.length;
  return { start, end: (page.runStart[ch[ch.length - 1]!] ?? 0) + Math.max(0, needle.length - consumed) };
}

function locateElided(items: readonly TextItemRect[], quote: string, page: FoldedPage, maxMatches: number): Match[] {
  const parts = quote
    .split(ELISION_SPLIT)
    .map((part) => fold(part.normalize("NFC")).folded)
    .filter((part) => part.length > 0);
  // One part long enough to anchor on; the others then only have to follow it closely, so a short tail
  // ("… net 30", "…万分之三") still counts. A CJK character carries a word's weight (v31.3).
  const weight = (part: string) => [...part].reduce((n, c) => n + (/[\u3400-\u9fff\uac00-\ud7af\u3040-\u30ff]/.test(c) ? 2 : 1), 0);
  if (parts.length < 2 || parts.some((part) => weight(part) < 4) || Math.max(...parts.map(weight)) < MIN_QUOTE_CHARS) return [];

  interface PartMatch extends PartCandidate {
    usedChain: boolean;
  }

  const candidatesFor = (part: string, minStart: number): PartMatch[] => {
    const cands: PartMatch[] = [];
    let from = Math.max(0, minStart);
    while (cands.length < 16) {
      const at = page.folded.indexOf(part, from);
      if (at < 0) break;
      if (minStart >= 0 && at - minStart > ELISION_MAX_GAP) break;
      const a = page.itemAt[at]!;
      const b = page.itemAt[at + part.length - 1]!;
      cands.push({
        runs: Array.from({ length: b - a + 1 }, (_, k) => a + k),
        start: at,
        end: at + part.length,
        usedChain: false,
      });
      from = at + 1;
    }
    const chains = chainLocateAll(items, part, Math.max(0, minStart));
    for (const ch of chains) {
      const { start, end } = chainSpan(page, ch, part);
      if (minStart >= 0 && start - minStart > ELISION_MAX_GAP) continue;
      cands.push({ runs: ch, start, end, usedChain: true });
    }
    return cands;
  };

  // Each further occurrence gets the search budget the first one had.
  let [visits, budget] = [0, 160];
  const search = (idx: number, prevEnd: number, prevRun: number): PartMatch[] | null => {
    if (idx >= parts.length) return [];
    if (visits > budget) return null;
    for (const cand of candidatesFor(parts[idx]!, prevEnd)) {
      visits += 1;
      if (!validElisionTransition(prevRun, cand.runs[0]!, cand.usedChain)) continue;
      const rest = search(idx + 1, cand.end, cand.runs[cand.runs.length - 1]!);
      if (rest !== null) return [cand, ...rest];
    }
    return null;
  };

  const out: Match[] = [];
  const seen = new Set<string>();
  for (const first of candidatesFor(parts[0]!, -1)) {
    if (out.length >= maxMatches || visits > budget) break;
    visits += 1;
    const rest = search(1, first.end, first.runs[first.runs.length - 1]!);
    if (!rest) continue;
    const matched = [first, ...rest];
    const runs = [...new Set(matched.flatMap((m) => m.runs))].sort((a, b) => a - b);
    if (seen.has(`${runs}`)) continue;
    seen.add(`${runs}`);
    budget += 160;
    const span = runs.slice(0, MAX_QUOTE_ITEMS).map((i) => items[i]!);
    const skipped = rest.map((m, k) => skippedText(items, page, matched[k]!.end, m.start));
    // A run two of the parts stand on is lit twice, and what the ellipsis left out between them is not.
    const rects = matched.flatMap((m) => quoteRects(items, page, m.runs, m.start, m.end)).slice(0, MAX_QUOTE_ITEMS);
    out.push({ items: span, rects, skipped });
  }
  return out;
}

/**
 * The page's words between two folded offsets, as written (v31 R-04). An
 * ellipsis may stand for up to `ELISION_MAX_GAP` characters, and until v31
 * nobody read them: "The Buyer shall … reimburse the Seller" was found, and
 * shown verified, over "shall not be required to reimburse".
 */
function skippedText(items: readonly TextItemRect[], page: FoldedPage, from: number, to: number): string {
  if (to <= from) return "";
  const first = page.itemAt[from]!;
  const last = page.itemAt[to - 1]!;
  // Every character between the parts as written, not just the folded ones:
  // folding drops a minus sign or a bracket, and `-5%` read from its first
  // digit would be `5%` (Codex on #182).
  const head = from > 0 && page.itemAt[from - 1] === first ? charEnd(items[first]!.text, page.offAt[from - 1]!) : 0;
  const tail = to < page.itemAt.length && page.itemAt[to] === last ? page.offAt[to]! : items[last]!.text.length;
  if (first === last) return items[first]!.text.slice(head, tail).trim();
  // Only runs in the quote's own column (Codex on #182): on a two-column page
  // the runs between the parts, in array order, include the other column's
  // lines. The column is that of the runs holding the parts on either side of
  // the gap; a run counts when it overlaps them horizontally.
  const box = (it: TextItemRect) => it.layout ?? it.rect;
  const before = box(items[page.itemAt[Math.max(0, from - 1)]!]!);
  const after = box(items[page.itemAt[Math.min(page.itemAt.length - 1, to)]!]!);
  const left = Math.min(before.x, after.x);
  const right = Math.max(before.x + before.width, after.x + after.width);
  const inColumn = (i: number) => {
    const r = box(items[i]!);
    return r.x < right && r.x + r.width > left;
  };
  const words: string[] = [];
  for (let i = first; i <= last; i++) {
    if (!inColumn(i)) continue;
    const text = items[i]!.text;
    words.push(i === first ? text.slice(head) : i === last ? text.slice(0, tail) : text);
  }
  return words.join(" ").trim();
}

/**
 * Locate a quote that starts near the foot of `itemsA` and continues near the
 * head of `itemsB`, tolerating a short running page number / header in the seam.
 */
export function locateAcrossPages(
  itemsA: readonly TextItemRect[],
  itemsB: readonly TextItemRect[],
  quote: string,
): CrossPageLocated | null {
  const { folded: needle } = fold(trimEdges(quote).normalize("NFC"));
  if (needle.length < Math.max(MIN_QUOTE_CHARS, 10) || itemsA.length === 0 || itemsB.length === 0) {
    return null;
  }
  const pageA = foldItems(itemsA);
  const pageB = foldItems(itemsB);
  if (pageA.folded.length === 0 || pageB.folded.length === 0) return null;

  const SEAM_ALLOWANCE = 180;
  const FOOTNOTE_SEAM_ALLOWANCE = 480;
  const tailWindowStart = Math.max(0, pageA.folded.length - (needle.length + FOOTNOTE_SEAM_ALLOWANCE));
  const headWindowEnd = Math.min(pageB.folded.length, needle.length + SEAM_ALLOWANCE);
  const headSlice = pageB.folded.slice(0, headWindowEnd);

  for (let split = needle.length - 4; split >= 4; split -= 1) {
    const left = needle.slice(0, split);
    const right = needle.slice(split);
    if (left.length < MIN_QUOTE_CHARS && right.length < MIN_QUOTE_CHARS) continue;

    const atA = pageA.folded.lastIndexOf(left);
    if (atA < tailWindowStart) continue;
    const trailingA = pageA.folded.length - (atA + left.length);
    if (trailingA > FOOTNOTE_SEAM_ALLOWANCE) continue;

    const atB = headSlice.indexOf(right);
    if (atB < 0 || atB > SEAM_ALLOWANCE) continue;

    const aFirst = pageA.itemAt[atA]!;
    const aLast = pageA.itemAt[atA + left.length - 1]!;
    if (trailingA > SEAM_ALLOWANCE) {
      const bodyH = geo(itemsA[aFirst]!).height;
      const bodyY = geo(itemsA[aLast]!).y;
      let footnoteOnly = true;
      let trailingChars = 0;
      for (let k = aLast + 1; k < itemsA.length; k += 1) {
        const len = pageA.parts[k]?.length ?? 0;
        if (len === 0) continue;
        trailingChars += len;
        const r = geo(itemsA[k]!);
        if (!(r.y < bodyY && (r.height < bodyH * 0.92 || len <= 12))) {
          footnoteOnly = false;
          break;
        }
      }
      if (!footnoteOnly || trailingChars === 0) continue;
    }
    const bFirst = pageB.itemAt[atB]!;
    const bLast = pageB.itemAt[atB + right.length - 1]!;
    const runsA = runsBetween(aFirst, aLast);
    const runsB = runsBetween(bFirst, bLast);
    return {
      status: "located",
      first: { items: runsA.map((i) => itemsA[i]!), rects: quoteRects(itemsA, pageA, runsA, atA, atA + left.length) },
      second: { items: runsB.map((i) => itemsB[i]!), rects: quoteRects(itemsB, pageB, runsB, atB, atB + right.length) },
    };
  }
  return null;
}

const CHAIN_VISIT_BUDGET = 20_000;
const CHAIN_MAX_ITEMS = 6_000;

interface Layout {
  right: number[];
  adjRowRight: number[];
  lineStart: boolean[];
  segLeft: number[];
  rowSegLeft: number[];
  hasLineBelow: boolean[];
}

const layoutCache = new WeakMap<readonly TextItemRect[], Layout>();

function sameLine(a: PdfRect, b: PdfRect): boolean {
  return Math.abs(a.y - b.y) < Math.max(a.height, b.height) * 0.6;
}

function layoutOf(items: readonly TextItemRect[], parts: readonly string[]): Layout {
  const cached = layoutCache.get(items);
  if (cached) return cached;
  const n = items.length;
  const right = new Array<number>(n).fill(-1);
  const adjRowRight = new Array<number>(n).fill(-1);
  const left = new Array<number>(n).fill(-1);
  const rowLeft = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    if ((parts[i]?.length ?? 0) === 0) continue;
    const a = geo(items[i]!);
    const gap = Math.max(a.height, 1) * 1.5;
    let best = -1;
    let bestGap = Infinity;
    let rowBest = -1;
    let rowBestGap = Infinity;
    for (let j = 0; j < n; j += 1) {
      if (j === i || (parts[j]?.length ?? 0) === 0) continue;
      const b = geo(items[j]!);
      if (!sameLine(a, b)) continue;
      const g = b.x - (a.x + a.width);
      if (g > -a.height * 0.5 && b.x > a.x) {
        // Two whole lines are of two columns nearer than that: a paper's stand 10 points apart (56.0).
        if (g < (Math.min(a.width, b.width) >= 100 ? gap * 0.6 : gap) && g < bestGap) {
          best = j;
          bestGap = g;
        }
        // Table-cell / diagram horizontal adjacency (`gap <= g < 260`) only between
        // compact cells (`< 180pt`) so two full-width prose columns never bridge mid-page.
        if (g >= gap && g < 260 && Math.min(a.width, b.width) < 180 && g < rowBestGap) {
          rowBest = j;
          rowBestGap = g;
        }
      }
    }
    right[i] = best;
    adjRowRight[i] = rowBest;
    if (best >= 0 && left[best]! < 0) left[best] = i;
    if (best >= 0 && rowLeft[best]! < 0) rowLeft[best] = i;
    if (rowBest >= 0 && rowLeft[rowBest]! < 0) rowLeft[rowBest] = i;
  }
  const segLeft = items.map((item, i) => {
    let k = i;
    for (let guard = 0; left[k]! >= 0 && guard < n; guard += 1) k = left[k]!;
    return k === i ? geo(item).x : geo(items[k]!).x;
  });
  const rowSegLeft = items.map((item, i) => {
    let k = i;
    for (let guard = 0; rowLeft[k]! >= 0 && guard < n; guard += 1) k = rowLeft[k]!;
    return k === i ? geo(item).x : geo(items[k]!).x;
  });
  const layout: Layout = {
    right,
    adjRowRight,
    lineStart: left.map((l) => l < 0),
    segLeft,
    rowSegLeft,
    hasLineBelow: [],
  };
  layout.hasLineBelow = items.map((_, i) =>
    items.some((__, j) => j !== i && isLineBelow(items, layout, i, j)),
  );
  layoutCache.set(items, layout);
  return layout;
}

function nextScore(items: readonly TextItemRect[], layout: Layout, a: number, b: number): number | null {
  if (layout.right[a] === b) return 0;
  if (layout.adjRowRight[a] === b) return 2;
  if (!layout.lineStart[b]) return null;
  const ra = geo(items[a]!);
  const rb = geo(items[b]!);
  if (isLineBelow(items, layout, a, b)) return 10 + (ra.y - rb.y);
  if (rb.x >= ra.x + ra.width && rb.y > ra.y && !sameLine(ra, rb) && !layout.hasLineBelow[a]) {
    return 10_000 - rb.y;
  }
  return null;
}

function isLineBelow(items: readonly TextItemRect[], layout: Layout, a: number, b: number): boolean {
  if (!layout.lineStart[b]) return false;
  const ra = geo(items[a]!);
  const rb = geo(items[b]!);
  const h = Math.max(ra.height, rb.height, 1);
  const drop = ra.y - rb.y;
  if (!(drop > h * 0.4 && drop < h * 3.2)) return false;
  if (Math.abs(rb.x - layout.segLeft[a]!) < h * 4) return true;
  return layout.rowSegLeft[a] !== layout.segLeft[a] && Math.abs(rb.x - layout.rowSegLeft[a]!) < h * 5;
}

function chainLocateAll(
  items: readonly TextItemRect[],
  needle: string,
  minFoldedOffset = 0,
  maxMatches = 8,
): number[][] {
  if (items.length > CHAIN_MAX_ITEMS) return [];
  const page = foldItems(items);
  const parts = page.parts;
  const layout = layoutOf(items, parts);
  let visits = 0;

  const continues = (j: number, rest: string) => {
    const part = parts[j]!;
    return part.length > 0 && (rest.startsWith(part) || part.startsWith(rest));
  };

  const successors = (from: number, rest: string, used: ReadonlySet<number>): number[] => {
    const r = layout.right[from]!;
    // An immediate word/run on the same prose line (`g < 0.85 * height`) cannot
    // be skipped over onto the next line without omitting words from the quote.
    // When `r` sits across a wider table-cell gutter (`g >= 0.85 * height`),
    // allow wrapping onto the next line of the SAME left-aligned cell (`<= r.x`).
    if (r >= 0) {
      const out: number[] = [];
      if (!used.has(r) && continues(r, rest)) out.push(r);
      const ra = geo(items[from]!);
      const rr = geo(items[r]!);
      const g = rr.x - (ra.x + ra.width);
      if (g >= Math.max(ra.height, 1) * 0.85) {
        const cellWraps: Array<{ j: number; score: number }> = [];
        for (let j = 0; j < parts.length; j += 1) {
          if (used.has(j) || !continues(j, rest) || !isLineBelow(items, layout, from, j)) continue;
          const rj = geo(items[j]!);
          if (Math.abs(rj.x - layout.segLeft[from]!) <= 4 && rj.x + 2 < rr.x) {
            cellWraps.push({ j, score: 10 + (ra.y - rj.y) });
          }
        }
        cellWraps.sort((p, q) => p.score - q.score);
        for (const w of cellWraps) out.push(w.j);
      }
      return out;
    }
    const found: Array<{ j: number; score: number }> = [];
    for (let j = 0; j < parts.length; j += 1) {
      if (used.has(j) || !continues(j, rest)) continue;
      const score = nextScore(items, layout, from, j);
      if (score !== null) found.push({ j, score });
    }
    return found.sort((p, q) => p.score - q.score).map((f) => f.j);
  };

  const extend = (from: number, consumed: number, path: number[], used: Set<number>): boolean => {
    if (consumed >= needle.length) return true;
    if (path.length >= MAX_QUOTE_ITEMS || visits > CHAIN_VISIT_BUDGET) return false;
    const rest = needle.slice(consumed);
    for (const j of successors(from, rest, used)) {
      visits += 1;
      path.push(j);
      used.add(j);
      if (extend(j, consumed + Math.min(parts[j]!.length, rest.length), path, used)) return true;
      path.pop();
      used.delete(j);
    }
    return false;
  };

  const out: number[][] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if ((page.runEnd[i] ?? 0) <= minFoldedOffset) continue;
    const part = parts[i]!;
    for (let offset = Math.max(0, part.length - needle.length + 1); offset < part.length; offset += 1) {
      const globalOffset = (page.runStart[i] ?? 0) + offset;
      if (globalOffset < minFoldedOffset) continue;
      const tail = part.slice(offset);
      if (!needle.startsWith(tail)) continue;
      const path = [i];
      if (extend(i, tail.length, path, new Set(path))) {
        out.push([...path]);
        if (out.length >= maxMatches) return out;
        break;
      }
      if (visits > CHAIN_VISIT_BUDGET) return out;
    }
  }
  return out;
}

export function unionRect(rects: readonly PdfRect[]): PdfRect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
