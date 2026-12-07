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
): { outcome: LocateOutcome; items: readonly TextItemRect[]; struckOnly?: boolean } {
  const unstruck = unstruckRuns(path, page, items);
  if (unstruck !== items) {
    // Revised page (42.0): prefer active (unstruck) text first so deleted values
    // are stripped from `passageAround` and cannot validate claims about active terms.
    const activeOutcome = locateQuote(unstruck, quote);
    if (activeOutcome.status === "located") {
      return { outcome: activeOutcome, items: unstruck };
    }
    const rawOutcome = locateQuote(items, quote);
    if (rawOutcome.status === "located") {
      // Every item in `unstruck` keeps its original `rect`, so computing `passageAround`
      // from `unstruck` strips deleted figures/words while preserving exact highlight geometry.
      const survivingChars = unstruck
        .filter((it) =>
          rawOutcome.rects.some(
            (r) =>
              it.rect.x < r.x + r.width &&
              it.rect.x + it.rect.width > r.x &&
              it.rect.y < r.y + r.height &&
              it.rect.y + it.rect.height > r.y,
          ),
        )
        .map((it) => it.text.trim())
        .join("")
        .length;
      return {
        outcome: rawOutcome,
        items: unstruck,
        ...(survivingChars < 4 ? { struckOnly: true } : {}),
      };
    }
    return { outcome: activeOutcome, items: unstruck };
  }
  const outcome = locateQuote(items, quote);
  return { outcome, items };
}

/** `locateAcrossPages` from `page` onto the next, returning the run lists that matched (preferring unstruck when redlines exist, 41.0/42.0). */
export function locateAcrossOnPagesWithItems(
  path: string | undefined,
  page: number,
  itemsA: readonly TextItemRect[],
  itemsB: readonly TextItemRect[],
  quote: string,
): { located: CrossPageLocated; itemsA: readonly TextItemRect[]; itemsB: readonly TextItemRect[]; struckOnly?: boolean } | null {
  if (path) {
    const [a, b] = [unstruckRuns(path, page, itemsA), unstruckRuns(path, page + 1, itemsB)];
    if (a !== itemsA || b !== itemsB) {
      const onActive = locateAcrossPages(a, b, quote);
      if (onActive) return { located: onActive, itemsA: a, itemsB: b };
      const onRaw = locateAcrossPages(itemsA, itemsB, quote);
      return onRaw ? { located: onRaw, itemsA, itemsB, struckOnly: true } : null;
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
