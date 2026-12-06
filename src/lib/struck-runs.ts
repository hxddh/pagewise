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

/** A page's runs with its struck-out words taken out, rectangles as they were; `items` itself when none are. */
function unstruckRuns(path: string | undefined, page: number, items: readonly TextItemRect[]): readonly TextItemRect[] {
  const phrases = path ? struckPhrases(path, page) : [];
  if (phrases.length === 0) return items;
  const out = items.map((it) => {
    let text = it.text;
    for (const phrase of phrases) text = text.replace(unnegated(phrase, "g"), " ");
    return { ...it, text };
  });
  return out.some((it, i) => it.text !== items[i]!.text) ? out : items;
}

/**
 * Locate `quote` among a page's runs, and when it is not there, among the same
 * runs with the page's struck-out words taken out. The runs returned are the
 * ones the quote was found among: their rectangles are the page's own.
 */
export function locateOnPage(
  path: string | undefined,
  page: number,
  items: readonly TextItemRect[],
  quote: string,
): { outcome: LocateOutcome; items: readonly TextItemRect[] } {
  const outcome = locateQuote(items, quote);
  const unstruck = outcome.status === "absent" ? unstruckRuns(path, page, items) : items;
  if (unstruck === items) return { outcome, items };
  const retry = locateQuote(unstruck, quote);
  return retry.status === "located" ? { outcome: retry, items: unstruck } : { outcome, items };
}

/** `locateAcrossPages` from `page` onto the next, returning the run lists that matched (unstruck when redlines were stripped, 41.0). */
export function locateAcrossOnPagesWithItems(
  path: string | undefined,
  page: number,
  itemsA: readonly TextItemRect[],
  itemsB: readonly TextItemRect[],
  quote: string,
): { located: CrossPageLocated; itemsA: readonly TextItemRect[]; itemsB: readonly TextItemRect[] } | null {
  const found = locateAcrossPages(itemsA, itemsB, quote);
  if (found) return { located: found, itemsA, itemsB };
  if (!path) return null;
  const [a, b] = [unstruckRuns(path, page, itemsA), unstruckRuns(path, page + 1, itemsB)];
  if (a === itemsA && b === itemsB) return null;
  const retry = locateAcrossPages(a, b, quote);
  return retry ? { located: retry, itemsA: a, itemsB: b } : null;
}

/** `locateAcrossPages` from `page` onto the next, with `locateOnPage`'s retry without struck-out words (v31.1). */
export function locateAcrossOnPages(
  path: string | undefined, page: number, itemsA: readonly TextItemRect[], itemsB: readonly TextItemRect[], quote: string,
): CrossPageLocated | null {
  return locateAcrossOnPagesWithItems(path, page, itemsA, itemsB, quote)?.located ?? null;
}
