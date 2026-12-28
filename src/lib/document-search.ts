import { markdownToPlainText } from "./markdown-text";
import type { PageText } from "./types";

export const MAX_SEARCH_HITS = 200;

export interface SearchHit {
  page: number;
  index: number;
  snippet: string;
  match: string;
  /** Its place among all the matches, when they were counted. */
  nth?: number;
}

/** Characters of a snippet either side of its match. */
export const SNIPPET_RADIUS = 80;
/**
 * The extractor's space where a line of Chinese or Japanese wrapped (51.0): "不超 过两小时".
 * The one after a heading's number is the page's own: "第七条 维护服务".
 */
const CJK_LINE_SPACE =
  /(?<=[\u3000-\u30ff\u3400-\u9fff\uff00-\uff60])(?<!第[一二三四五六七八九十百零〇\d]{1,6}[条章节]|附[件录表][一二三四五六七八九十\d]{1,3}) (?=[\u3000-\u30ff\u3400-\u9fff\uff00-\uff60])/g;

/** The nearest place at or inside `at` that does not cut a word: "…to thi" said nothing (52.0). */
function wordEdge(text: string, at: number, step: 1 | -1, stop: number): number {
  const word = /[\p{L}\p{N}]/u;
  const solid = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  let i = at;
  // A word longer than this is not one to give up for its edge.
  for (let n = 0; n < 24 && i !== stop && i > 0 && i < text.length; n += 1) {
    const [a, b] = [text[i - 1]!, text[i]!];
    if (!word.test(a) || !word.test(b) || solid.test(a) || solid.test(b)) return i;
    i += step;
  }
  return i === stop ? stop : i <= 0 || i >= text.length ? i : at;
}

function snippetAround(text: string, index: number, matchLen: number, radius = SNIPPET_RADIUS): string {
  const start = wordEdge(text, Math.max(0, index - radius), 1, index);
  const end = wordEdge(text, Math.min(text.length, index + matchLen + radius), -1, index + matchLen);
  const chunk = text.slice(start, end).replace(/\s+/g, " ").replace(CJK_LINE_SPACE, "").trim();
  return `${start > 0 ? "…" : ""}${chunk}${end < text.length ? "…" : ""}`;
}

/**
 * A hyphen that ends a line, and the break after it: `im-\nprove`. The extractor writes a
 * line break inside a paragraph as a space, so `de- fendant` is one word too (v47.1 review
 * §2.2) — unless what follows is a conjunction: "pre- and post-war" is a suspended hyphen,
 * and joining it made "preand", so "pre and post" found nothing (v47 review §3.3-2).
 */
const LINE_WRAP_HYPHEN_STICKY =
  /[-\u2010\u2011]\s+(?!(?:and|or|nor|to|und|oder|bis|et|ou|y|o|e|en|of)(?!\p{L}))/iuy;
/** A suspended hyphen: after a letter, before a space or the end of the text. */
const SUSPENDED_HYPHEN_STICKY = /[-\u2010\u2011](?=\s|$)/uy;

/**
 * Heads the text read inside a page's figures, after the page's own text (v31 A4).
 * Searched as blank (v47 review §3.3-1): it is not on the page, so it has no run to
 * light, and a hit on it shifted every later hit's number on that page by one.
 */
export const FIGURE_TEXT_HEADING = "[Text in figures]";
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

/**
 * NFKC + lowercase fold with exact source UTF-16 index mapping:
 * - expands ligatures (`ﬁ` -> `fi`, `ﬂ` -> `fl`, `ﬀ` -> `ff`) and fullwidth ASCII,
 * - drops soft hyphens (`\u00AD`) and joins hyphenated line wraps (`im-\nprove`, `im- prove`),
 * - drops a suspended hyphen (`pre- and post-war` -> `pre and postwar`),
 * - omits whitespace between adjacent CJK characters so wrapped CJK phrases match seamlessly,
 * - collapses other runs of whitespace (including line breaks) into a single `" "`,
 * - drops accents from Latin letters (`naïve` -> `naive`, `Société` -> `societe`), never from CJK
 *   (`が` keeps its voicing mark, Hangul is not split into jamo),
 * - drops a hyphen joining two letters (`co-operation` -> `cooperation`), so a compound is found
 *   whichever way it is spelt (v43.1).
 */
/** Typeset punctuation searched as typed (v31.3): `Seller’s` for "Seller's", `non‑compete`, `2019–2020`. */
const TYPOGRAPHIC: Record<string, string> = Object.fromEntries([
  ...[..."\u2018\u2019\u201b\u02bc\u2032"].map((c) => [c, "'"]),
  ...[..."\u201c\u201d\u201e\u201f\u2033"].map((c) => [c, '"']),
  ...[..."\u2010\u2011\u2012\u2013\u2014\u2015\u2212"].map((c) => [c, "-"]),
]);

/** Latin letters that carry a diacritic: Latin-1, Extended-A/B, IPA and Latin Extended Additional. */
const ACCENTED_LATIN = /[\u00c0-\u02af\u1e00-\u1eff]/;
const COMBINING_MARK = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff]/;
const LATIN_LETTER = /\p{Script=Latin}/u;
const COMPOUND_HYPHEN = new Set(["-", "\u2010", "\u2011"]);

/** `ï` -> `i`, `é` -> `e`; `ß`, `æ`, `ø` and other letters with no combining mark stay as they are. */
export function stripLatinDiacritics(unit: string): string {
  return ACCENTED_LATIN.test(unit) ? unit.normalize("NFD").replace(/\p{M}+/gu, "") : unit;
}

/** A letter on both sides, neither CJK: a compound's hyphen (`co-operation`, `e-mail`), not a range or a minus. */
function isCompoundHyphen(text: string, i: number): boolean {
  const before = text[i - 1];
  const after = text[i + 1];
  return (
    before !== undefined &&
    after !== undefined &&
    /\p{L}/u.test(before) &&
    /\p{L}/u.test(after) &&
    !CJK_CHAR.test(before) &&
    !CJK_CHAR.test(after)
  );
}

export function foldWithMap(text: string): { folded: string; map: Int32Array } {
  const len = text.length;
  if (len === 0) return { folded: "", map: new Int32Array(0) };

  const chunks: string[] = [];
  let curChunk = "";
  let mapBuf = new Int32Array(Math.max(16, len));
  let outLen = 0;
  const pushUnit = (unit: string, srcIdx: number) => {
    curChunk += unit;
    if (curChunk.length >= 4096) {
      chunks.push(curChunk);
      curChunk = "";
    }
    if (outLen >= mapBuf.length) {
      const grown = new Int32Array(mapBuf.length * 2);
      grown.set(mapBuf);
      mapBuf = grown;
    }
    mapBuf[outLen++] = srcIdx;
  };

  let i = 0;
  let prevWasSpace = false;
  let lastNonSpaceChar = "";

  while (i < len) {
    const cu = text.charCodeAt(i);

    // Fast-path printable non-hyphen, non-space ASCII (`0x21..0x7E` minus `-`):
    // skips ICU `normalize("NFKC")` + regex per character across 500+ page books (29.0).
    if (cu > 0x20 && cu < 0x7f && cu !== 0x2d) {
      const lower = cu >= 0x41 && cu <= 0x5a ? String.fromCharCode(cu + 32) : text[i]!;
      pushUnit(lower, i);
      prevWasSpace = false;
      lastNonSpaceChar = lower;
      i += 1;
      continue;
    }

    // Fast-path ASCII whitespace (` `, `\t`, `\n`, `\r`) when previous non-space wasn't CJK.
    if (cu === 0x20 || cu === 0x09 || cu === 0x0a || cu === 0x0d) {
      if (!prevWasSpace) {
        if (lastNonSpaceChar.charCodeAt(0) < 0x80 || !CJK_CHAR.test(lastNonSpaceChar)) {
          pushUnit(" ", i);
          prevWasSpace = true;
        } else {
          let nextIdx = i + 1;
          while (nextIdx < len && /\s|\u00ad/.test(text[nextIdx]!)) nextIdx += 1;
          const nextCh =
            nextIdx < len
              ? String.fromCodePoint(text.codePointAt(nextIdx)!).normalize("NFKC")
              : "";
          if (!CJK_CHAR.test(nextCh)) {
            pushUnit(" ", i);
            prevWasSpace = true;
          }
        }
      }
      i += 1;
      continue;
    }

    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const width = ch.length;

    if (cp === 0x00ad) {
      i += width;
      continue;
    }

    if (
      (ch === "-" || ch === "\u2010" || ch === "\u2011") &&
      i > 0 &&
      /\p{L}/u.test(text[i - 1]!)
    ) {
      LINE_WRAP_HYPHEN_STICKY.lastIndex = i;
      const m = LINE_WRAP_HYPHEN_STICKY.exec(text);
      // A capital after a space opens a word of its own: "Section A- Payment terms" (48.0).
      const next = m ? text[i + m[0].length] ?? "" : "";
      if (m && /\p{L}/u.test(next) && (/\n/.test(m[0]) || !/\p{Lu}/u.test(next))) {
        i += m[0].length;
        continue;
      }
      SUSPENDED_HYPHEN_STICKY.lastIndex = i;
      if (!CJK_CHAR.test(text[i - 1]!) && SUSPENDED_HYPHEN_STICKY.test(text)) {
        i += width;
        continue;
      }
    }

    if (COMPOUND_HYPHEN.has(ch) && isCompoundHyphen(text, i)) {
      i += width;
      continue;
    }

    // A combining mark left over from decomposed source text (`nai\u0308ve`) folds away after a Latin letter.
    if (COMBINING_MARK.test(ch) && LATIN_LETTER.test(lastNonSpaceChar) && !prevWasSpace) {
      i += width;
      continue;
    }

    const norm = stripLatinDiacritics((TYPOGRAPHIC[ch] ?? ch).normalize("NFKC").toLowerCase());
    for (const unit of norm) {
      if (/\s/.test(unit)) {
        if (!prevWasSpace) {
          let nextIdx = i + width;
          while (nextIdx < len && /\s|\u00ad/.test(text[nextIdx]!)) nextIdx += 1;
          const nextCh =
            nextIdx < len
              ? String.fromCodePoint(text.codePointAt(nextIdx)!).normalize("NFKC")
              : "";
          if (CJK_CHAR.test(lastNonSpaceChar) && CJK_CHAR.test(nextCh)) {
            continue;
          }
          pushUnit(" ", i);
          prevWasSpace = true;
        }
      } else {
        pushUnit(unit, i);
        prevWasSpace = false;
        lastNonSpaceChar = unit;
      }
    }
    i += width;
  }

  if (curChunk) chunks.push(curChunk);
  return {
    folded: chunks.length === 1 ? chunks[0]! : chunks.join(""),
    map: mapBuf.subarray(0, outLen),
  };
}

interface FoldedPageEntry {
  normText: string;
  folded: string;
  map: Int32Array;
}

const MAX_FOLD_CACHE = 2_000;
const foldPageCache = new Map<string, FoldedPageEntry>();

export function clearSearchFoldCache(): void {
  foldPageCache.clear();
}

function getFoldedPage(rawMarkdown: string): FoldedPageEntry {
  const hit = foldPageCache.get(rawMarkdown);
  if (hit) {
    foldPageCache.delete(rawMarkdown);
    foldPageCache.set(rawMarkdown, hit);
    return hit;
  }
  const normText = markdownToPlainText(rawMarkdown).normalize("NFC");
  // Blanked to the same length, so positions in `map` still index `normText`.
  const searched = normText.includes(FIGURE_TEXT_HEADING)
    ? normText.replaceAll(FIGURE_TEXT_HEADING, " ".repeat(FIGURE_TEXT_HEADING.length))
    : normText;
  const { folded, map } = foldWithMap(searched);
  const entry: FoldedPageEntry = { normText, folded, map };
  foldPageCache.set(rawMarkdown, entry);
  while (foldPageCache.size > MAX_FOLD_CACHE) {
    const oldest = foldPageCache.keys().next().value;
    if (oldest === undefined) break;
    foldPageCache.delete(oldest);
  }
  return entry;
}

export function searchDocumentPages(
  pages: PageText[],
  query: string,
  limit = 80,
  /** Latin queries match at word starts only: "AI" not in "maintain", but in "本公司的AI" (the assistant's search, v31.3). */
  wordStart = false,
  radius = SNIPPET_RADIUS,
  /** Takes how many matches there are in all, past `limit` too (56.0): "200 matches" was only the list's length. */
  tally: { total: number } | null = null,
): SearchHit[] {
  const rawQuery = query.trim();
  if (!rawQuery) return [];

  const foldedQuery = foldWithMap(rawQuery.normalize("NFC")).folded.trim();
  if (!foldedQuery) return [];

  // Positions first, snippets only for the hits kept: a word on every page of a
  // book has tens of thousands of occurrences and the caller keeps `limit` (38.0).
  interface Found { page: number; normText: string; start: number; end: number; nth: number }
  const perPage: Found[][] = [];
  let totalHits = 0;
  let seen = 0;
  if (tally) tally.total = 0;
  const toHit = (f: Found): SearchHit => ({
    page: f.page,
    index: f.start,
    ...(tally && { nth: f.nth }),
    match: f.normText.slice(f.start, f.end),
    snippet: snippetAround(f.normText, f.start, f.end - f.start, radius),
  });

  for (const { page, text } of pages) {
    const { normText, folded, map } = getFoldedPage(text);

    const pageHits: Found[] = [];
    let from = 0;
    const pageCap = Math.min(limit, 500);
    while (tally || pageHits.length < pageCap) {
      const idx = folded.indexOf(foldedQuery, from);
      if (idx === -1) break;
      if (wordStart && /^[a-z0-9]/.test(foldedQuery)) {
        // A folded-away compound hyphen still starts a word: "compete" in "non-compete".
        const atCompound = COMPOUND_HYPHEN.has(normText[(map[idx] ?? 0) - 1] ?? "");
        if (!atCompound && /[\p{Script=Latin}\p{N}]/u.test(folded[idx - 1] ?? "")) {
          from = idx + 1;
          continue;
        }
        // Short acronyms and bare numbers (`AI`, `US`, `10`) must end on a word
        // boundary too, otherwise `AI` matches `air`/`aim` across hundreds of pages (41.0).
        if (
          foldedQuery.length <= 3 &&
          /^[a-z0-9]+$/.test(foldedQuery) &&
          /[\p{Script=Latin}\p{N}]/u.test(folded[idx + foldedQuery.length] ?? "")
        ) {
          from = idx + 1;
          continue;
        }
      }

      seen += 1;
      from = idx + Math.max(1, foldedQuery.length);
      if (pageHits.length >= pageCap) continue;

      const startOrig = map[idx] ?? 0;
      const lastFoldIdx = idx + foldedQuery.length - 1;
      const lastOrig = map[lastFoldIdx] ?? startOrig;
      const lastCp = normText.codePointAt(lastOrig);
      const lastWidth = lastCp !== undefined ? String.fromCodePoint(lastCp).length : 1;
      const endOrig = Math.min(normText.length, lastOrig + lastWidth);

      pageHits.push({ page, normText, start: startOrig, end: endOrig, nth: seen });
    }

    if (pageHits.length > 0) {
      perPage.push(pageHits);
      totalHits += pageHits.length;
    }
  }

  if (tally) tally.total = seen;
  if (totalHits <= limit) return perPage.flat().map(toHit);

  // Fair multi-page allocation: never let a single dense page monopolize `limit`
  // and starve later matching pages.
  const selected: Found[] = [];
  const cursors = new Array<number>(perPage.length).fill(0);
  while (selected.length < limit) {
    let progressed = false;
    for (let p = 0; p < perPage.length && selected.length < limit; p += 1) {
      const idx = cursors[p]!;
      const list = perPage[p]!;
      if (idx < list.length) {
        selected.push(list[idx]!);
        cursors[p] = idx + 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return selected.sort((a, b) => a.page - b.page || a.start - b.start).map(toHit);
}

