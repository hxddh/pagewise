/**
 * Locating a quote on a revised page (v31 R-02).
 *
 * Redlines keep deleted clauses in the text layer (`<s>…</s>` / `~~…~~` from
 * pdf-inspector, or a `/StrikeOut` annotation). A text layer keeps a
 * deletion's glyphs, so an honest quote of the clause as revised ("Setup fee:
 * $350 per site") was "not on the page" while the page's runs read "Setup
 * fee: $500 $350 per site". When a quote is absent from a page's runs as they
 * are, it is looked for again among the same runs with the page's struck-out
 * words taken out. Deterministic location only: nothing here judges what the
 * sentence around the quote says.
 */
import { docCache } from "./doc-cache";
import { locateAcrossPages, locateQuote, type CrossPageLocated, type LocateOutcome } from "./quote-locate";
import type { TextItemRect } from "./types";

const STRUCK_SPAN_RE = /<(?:s|del|strike)\b[^>]*>([\s\S]*?)<\/(?:s|del|strike)>|~~([^\n~]+?)~~/gi;
const INLINE_TAG_RE = /<\/?(?:u|s|del|strike|br|sup|sub|b|i|em|strong)\s*\/?>/gi;

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `phrase`, any spacing, not negated by a prefix ("non-refundable", 不可退还) nor inside a longer number
 * or word (150万元, 25%, "capital") — nor a signed one: 5% is not in -5% or −5% (v34).
 */
function unnegated(phrase: string, flags: string): RegExp {
  const p = phrase.replace(/\s+/g, "");
  const guard = /^[a-z]/i.test(p) ? "(?<![a-z]-?)" : /^[㐀-鿿]/.test(p) ? "(?<![不非无未免没])" : /^\d/.test(p) ? "(?<![\\d.,\\-−])" : "";
  const end = /[a-z]$/i.test(p) ? "(?![a-zA-Z])" : /\d$/.test(p) ? "(?![\\d]|[.,]\\d)" : "";
  return new RegExp(guard + [...p].map(escapeRe).join("\\s*") + end, flags);
}

/**
 * Words struck out on `page` — `<s>`/`~~` spans whose wording does not also
 * stand unstruck there, and `/StrikeOut` annotations whose wording the page
 * carries once.
 */
function struckPhrases(path: string, page: number): string[] {
  const doc = typeof docCache.get === "function" ? docCache.get(path) : undefined;
  const pages = typeof docCache.getPages === "function" ? docCache.getPages(path) : (doc?.pages ?? []);
  const md = pages.find((p) => p.page === page)?.text ?? "";
  const plain = (t: string) => t.replace(INLINE_TAG_RE, " ").replace(/\s+/g, "");
  const active = md.replace(STRUCK_SPAN_RE, " ").replace(INLINE_TAG_RE, " ");
  return [
    ...[...md.matchAll(STRUCK_SPAN_RE)].map((m) => plain(m[1] ?? m[2] ?? "")).filter((p) => !unnegated(p, "").test(active)),
    ...(doc?.annotations ?? [])
      .filter((a) => a.page === page && a.subtype === "StrikeOut" && a.quoted)
      .map((a) => plain(a.quoted!))
      .filter((p) => (md.replace(INLINE_TAG_RE, " ").match(unnegated(p, "g")) ?? []).length <= 1),
  ].filter((p) => [...p].length >= 2);
}

/**
 * Each run's characters marked with the struck span that covers them (v43):
 * 0 for live text, `k + 1` for `spans[k]`, the span's wording as the run
 * writes it. Null when the page has no struck words.
 */
function struckMarks(
  path: string | undefined,
  page: number,
  items: readonly TextItemRect[],
): { marks: Uint16Array[]; spans: string[] } | null {
  const phrases = path ? struckPhrases(path, page) : [];
  if (phrases.length === 0) return null;
  const spans: string[] = [];
  const marks = items.map((it) => {
    const mark = new Uint16Array(it.text.length);
    for (const phrase of phrases) {
      for (const m of it.text.matchAll(unnegated(phrase, "g"))) {
        spans.push(m[0]);
        mark.fill(spans.length, m.index!, m.index! + m[0].length);
      }
    }
    return mark;
  });
  return { marks, spans };
}

/** A page's runs with its struck-out words taken out, rectangles as they were; `items` itself when none are. */
function unstruckRuns(path: string | undefined, page: number, items: readonly TextItemRect[]): readonly TextItemRect[] {
  const phrases = path ? struckPhrases(path, page) : [];
  if (phrases.length === 0) return items;
  const out = items.map((it) => {
    let text = it.text;
    for (const phrase of phrases) text = text.replace(unnegated(phrase, "g"), " ");
    return text === it.text ? it : { ...it, text, cut: true };
  });
  return out.some((it, i) => it.text !== items[i]!.text) ? out : items;
}

// The folding `quote-locate` matches quotes under (case, width, spacing,
// hyphens, quote marks and inline tags ignored), repeated here so a quote's
// characters can be told struck or live one by one (v43).
const DROPPED = /[\s\-\u00AD\u2010\u2011\u2012\u2013\u2014\u2212*#\\|~=]/;
const QUOTE_MARKS = /['"`\u00B4\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F\u2032\u2033\u300C\u300D\u300E\u300F\uFF02\uFF07«»]/;
const EDGE_ELISION = /^\s*\[?\s*(?:…|\.{3,}|⋯)\s*\]?\s*|\s*\[?\s*(?:…|\.{3,}|⋯)\s*\]?\s*$/g;
const ELISION_SPLIT = /\s*(?:\[\s*(?:…|\.{3,}|⋯)\s*\]|…|\.{3,}|⋯)\s*/;

function foldWithMarks(text: string, mark: Uint16Array | undefined, out: { folded: string; marks: number[] }): void {
  const cleaned = text.normalize("NFC").replace(INLINE_TAG_RE, (m) => " ".repeat(m.length));
  // NFC may shorten the text; marks are read by the original offsets only when lengths agree.
  const aligned = cleaned.length === text.length;
  let offset = 0;
  for (const ch of cleaned) {
    for (const unit of ch.normalize("NFKC").toLowerCase()) {
      if (DROPPED.test(unit) || QUOTE_MARKS.test(unit)) continue;
      out.folded += unit;
      out.marks.push(aligned && mark ? (mark[offset] ?? 0) : 0);
    }
    offset += ch.length;
  }
}

export interface StruckCoverage {
  /** Folded characters of the quote that are struck out, and that are live. */
  struck: number;
  live: number;
  /** The struck spans the quote covers, as the page writes them. */
  words: string[];
}

/**
 * Which of the quote's own characters are struck out (v43). v42 summed the
 * live text of every run the quote touched, so a quote of deleted wording
 * inside a run that also held live words — `Seller shall <s>not</s> be
 * liable`, `Fees: <s>All payments are non-refundable.</s> Refunds …` — read as
 * live. Null when the quote is not found as written (a chained or elided
 * match the plain search cannot follow): the caller then falls back to runs.
 */
export function struckCoverage(
  pages: ReadonlyArray<{ items: readonly TextItemRect[]; marks: { marks: Uint16Array[]; spans: string[] } | null }>,
  quote: string,
): StruckCoverage | null {
  const hay = { folded: "", marks: [] as number[] };
  const spans: string[] = [];
  for (const pg of pages) {
    const offset = spans.length;
    if (pg.marks) spans.push(...pg.marks.spans);
    pg.items.forEach((it, i) => {
      const mark = pg.marks?.marks[i];
      const shifted = mark && offset > 0 ? mark.map((v) => (v ? v + offset : 0)) : mark;
      foldWithMarks(it.text, shifted, hay);
    });
  }
  const parts = quote
    .replace(EDGE_ELISION, "")
    .split(ELISION_SPLIT)
    .map((part) => {
      const f = { folded: "", marks: [] as number[] };
      foldWithMarks(part, undefined, f);
      return f.folded;
    })
    .filter(Boolean);
  if (parts.length === 0) return null;
  let from = 0;
  let struck = 0;
  let live = 0;
  const hit = new Set<number>();
  for (const part of parts) {
    const at = hay.folded.indexOf(part, from);
    if (at < 0) return null;
    for (let k = at; k < at + part.length; k += 1) {
      const m = hay.marks[k]!;
      if (m) {
        struck += 1;
        hit.add(m);
      } else live += 1;
    }
    from = at + part.length;
  }
  return { struck, live, words: [...hit].sort((x, y) => x - y).map((m) => spans[m - 1]!).filter(Boolean) };
}

/** Fewer live characters than this and a quote is of struck-out words only. */
const MIN_LIVE_CHARS = 4;

/**
 * Locate `quote` among a page's runs, and when it is not there, among the same
 * runs with the page's struck-out words taken out. The runs returned are the
 * ones the passage is read from (struck words out); `matched` are the ones the
 * quote was found among, for finding every occurrence of it (v43).
 *
 * A quote found only with its struck words in is judged by its own
 * characters (v43): `struckOnly` when (almost) none of them are live, and
 * `struckWords` names the struck spans it covers, so a claim that leans on
 * them ("not", a deleted clause) is caught even when live words surround them.
 */
export function locateOnPage(
  path: string | undefined,
  page: number,
  items: readonly TextItemRect[],
  quote: string,
): {
  outcome: LocateOutcome;
  items: readonly TextItemRect[];
  matched: readonly TextItemRect[];
  struckOnly?: boolean;
  struckWords?: string[];
} {
  const unstruck = unstruckRuns(path, page, items);
  if (unstruck !== items) {
    // Revised page (42.0): prefer active (unstruck) text first so deleted values
    // are stripped from `passageAround` and cannot validate claims about active terms.
    const activeOutcome = locateQuote(unstruck, quote);
    if (activeOutcome.status === "located") {
      return { outcome: activeOutcome, items: unstruck, matched: unstruck };
    }
    const rawOutcome = locateQuote(items, quote);
    if (rawOutcome.status === "located") {
      // Every item in `unstruck` keeps its original `rect`, so computing `passageAround`
      // from `unstruck` strips deleted figures/words while preserving exact highlight geometry.
      const coverage = struckCoverage([{ items, marks: struckMarks(path, page, items) }], quote);
      const live = coverage ? coverage.live : liveCharsInRuns(unstruck, rawOutcome.rects);
      return {
        outcome: rawOutcome,
        items: unstruck,
        matched: items,
        ...(live < MIN_LIVE_CHARS ? { struckOnly: true } : {}),
        ...(coverage && coverage.words.length > 0 ? { struckWords: coverage.words } : {}),
      };
    }
    return { outcome: activeOutcome, items: unstruck, matched: unstruck };
  }
  const outcome = locateQuote(items, quote);
  return { outcome, items, matched: items };
}

/** v42's measure, kept for a quote the plain search cannot follow: live text of the runs it touches. */
function liveCharsInRuns(unstruck: readonly TextItemRect[], rects: readonly { x: number; y: number; width: number; height: number }[]): number {
  return unstruck
    .filter((it) =>
      rects.some(
        (r) =>
          it.rect.x < r.x + r.width &&
          it.rect.x + it.rect.width > r.x &&
          it.rect.y < r.y + r.height &&
          it.rect.y + it.rect.height > r.y,
      ),
    )
    .map((it) => it.text.trim())
    .join("").length;
}

/**
 * `locateAcrossPages` from `page` onto the next, returning the run lists that
 * matched (preferring unstruck when redlines exist, 41.0/42.0). v43: judged by
 * the same rule as one page — by the quote's own characters — where v42 called
 * every raw-only match across a break `struckOnly`, so an honest claim over a
 * quote that kept a struck "promptly" was flagged, and returned the raw runs,
 * so the passage still carried the deleted words.
 */
export function locateAcrossOnPagesWithItems(
  path: string | undefined,
  page: number,
  itemsA: readonly TextItemRect[],
  itemsB: readonly TextItemRect[],
  quote: string,
): {
  located: CrossPageLocated;
  itemsA: readonly TextItemRect[];
  itemsB: readonly TextItemRect[];
  struckOnly?: boolean;
  struckWords?: string[];
} | null {
  if (path) {
    const [a, b] = [unstruckRuns(path, page, itemsA), unstruckRuns(path, page + 1, itemsB)];
    if (a !== itemsA || b !== itemsB) {
      const onActive = locateAcrossPages(a, b, quote);
      if (onActive) return { located: onActive, itemsA: a, itemsB: b };
      const onRaw = locateAcrossPages(itemsA, itemsB, quote);
      if (!onRaw) return null;
      const coverage = struckCoverage(
        [
          { items: itemsA, marks: struckMarks(path, page, itemsA) },
          { items: itemsB, marks: struckMarks(path, page + 1, itemsB) },
        ],
        quote,
      );
      const live = coverage
        ? coverage.live
        : liveCharsInRuns(a, onRaw.first.rects) + liveCharsInRuns(b, onRaw.second.rects);
      return {
        located: onRaw,
        itemsA: a,
        itemsB: b,
        ...(live < MIN_LIVE_CHARS ? { struckOnly: true } : {}),
        ...(coverage && coverage.words.length > 0 ? { struckWords: coverage.words } : {}),
      };
    }
  }
  const found = locateAcrossPages(itemsA, itemsB, quote);
  return found ? { located: found, itemsA, itemsB } : null;
}

/** `locateAcrossPages` from `page` onto the next, with `locateOnPage`'s retry without struck-out words (v31.1). */
export function locateAcrossOnPages(
  path: string | undefined, page: number, itemsA: readonly TextItemRect[], itemsB: readonly TextItemRect[], quote: string,
): CrossPageLocated | null {
  return locateAcrossOnPagesWithItems(path, page, itemsA, itemsB, quote)?.located ?? null;
}
