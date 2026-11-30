/**
 * Deterministic strikethrough safety check for citation and finding verification (28.0).
 * Redlines keep deleted clauses in the text layer (`<s>…</s>` / `~~…~~` from pdf-inspector, or a
 * `/StrikeOut` annotation). An answer stating a struck term as active fact, without disclosing the
 * deletion, is downgraded to `mismatch` ("Check the page") by `withClaim` and `placeFinding`.
 */
import { docCache } from "./doc-cache";
import { locateAcrossPages, locateQuote, type CrossPageLocated, type LocateOutcome } from "./quote-locate";
import { quantities, statedIn } from "./quantities";
import type { PdfRect, TextItemRect } from "./types";

const DISCLOSED_STRIKE_RE =
  /\b(?:struck(?:\s+out|\s+through)?|strikethrough|deleted?|removed?|crossed\s+out|lined\s+out|redlined?|void(?:ed)?|repealed?|omitted|superseded|cancelled|canceled|rescinded|no\s+longer\s+in\s+effect)\b|删除|删去|划掉|划除|划线删除|作废|废止|失效|已取消/i;

const STRUCK_SPAN_RE = /<(?:s|del|strike)\b[^>]*>([\s\S]*?)<\/(?:s|del|strike)>|~~([^\n~]+?)~~/gi;
const INLINE_TAG_RE = /<\/?(?:u|s|del|strike|br|sup|sub|b|i|em|strong)\s*\/?>/gi;
const FOLD_DROP_RE = /[\s\-\u00AD\u2010-\u2014\u2212*#\\|~='"“”‘’「」『』«»`]/g;

function foldForStrike(text: string): string {
  return text
    .replace(INLINE_TAG_RE, " ")
    .normalize("NFKC")
    .toLowerCase()
    .replace(FOLD_DROP_RE, "");
}

function cleanLabel(raw: string): string {
  const plain = raw.replace(INLINE_TAG_RE, "").replace(/\s+/g, " ").trim();
  const clipped = plain.length > 42 ? `${plain.slice(0, 42)}…` : plain;
  return clipped ? `~~${clipped}~~` : "~~struck-out text~~";
}

function rectsOverlapStrikeOut(quoteRect: PdfRect, strikeRect: PdfRect): boolean {
  const xOverlap =
    Math.min(quoteRect.x + quoteRect.width, strikeRect.x + strikeRect.width) -
    Math.max(quoteRect.x, strikeRect.x);
  if (xOverlap <= 0) return false;
  const minWidth = Math.max(1, Math.min(quoteRect.width, strikeRect.width));
  if (xOverlap < minWidth * 0.35) return false;
  const strikeMidY = strikeRect.y + strikeRect.height / 2;
  const pad = Math.max(2, quoteRect.height * 0.25);
  return strikeMidY >= quoteRect.y - pad && strikeMidY <= quoteRect.y + quoteRect.height + pad;
}

function pageOf(path: string, page: number) {
  const doc = typeof docCache.get === "function" ? docCache.get(path) : undefined;
  const pages = typeof docCache.getPages === "function" ? docCache.getPages(path) : (doc?.pages ?? []);
  return { doc, md: pages.find((p) => p.page === page)?.text ?? "" };
}

export function claimDisclosesStrikethrough(claim: string): boolean {
  return DISCLOSED_STRIKE_RE.test(claim);
}

const MINOR_WORDS = new Set([
  "the", "and", "for", "per", "are", "was", "were", "its", "any", "all", "has", "had", "with",
  "from", "this", "that", "such", "each", "which", "into", "upon", "than",
]);
// "shall" and "will" are not minor: `<s>shall</s> may` turns an obligation into a permission (Codex on #182).

/** Lower-cased plain text, hyphenated words joined ("non-refundable" is one word, not "refundable"). */
const norm = (text: string) =>
  text.replace(INLINE_TAG_RE, " ").normalize("NFKC").toLowerCase().replace(/([a-z])-(?=[a-z])/g, "$1");

/** Numbers, Latin words and CJK runs: what a struck phrase and a claim are compared by. */
function tokensOf(text: string): string[] {
  const t = norm(text);
  const numbers = [...t.matchAll(/\d+(?:[.,]\d+)*/g)].map((m) => m[0].replace(/,/g, ""));
  const words = [...t.matchAll(/[a-z]{2,}/g)].map((m) => m[0]).filter((w) => !MINOR_WORDS.has(w));
  const cjk = [...t.matchAll(/[\u3400-\u9fff]{2,}/g)].map((m) => m[0]);
  return [...numbers, ...words, ...cjk];
}

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `phrase`, any spacing, not negated by a prefix (v31.1; "non-refundable", 不可退还) nor inside a longer number or word (150万元, 25%, "capital"). */
function unnegated(phrase: string, flags: string): RegExp {
  const p = phrase.replace(/\s+/g, "");
  const guard = /^[a-z]/i.test(p) ? "(?<![a-z]-?)" : /^[\u3400-\u9fff]/.test(p) ? "(?<![不非无未免没])" : /^\d/.test(p) ? "(?<![\\d.,])" : "";
  const end = /[a-z]$/i.test(p) ? "(?![a-zA-Z])" : /\d$/.test(p) ? "(?![\\d]|[.,]\\d)" : "";
  return new RegExp(guard + [...p].map(escapeRe).join("\\s*") + end, flags);
}

/** Numbers, Latin words and single CJK characters, in order: what a clause is aligned by. */
const unitsOf = (text: string) => [...norm(text).matchAll(/\d+(?:[.,]\d+)*|[a-z]+|[\u3400-\u9fff]/g)].map((m) => m[0].replace(/,/g, ""));

const says = (units: readonly string[], seg: readonly string[]) => units.some((_, k) => seg.every((u, i) => units[k + i] === u));

/**
 * Where a revision changed wording: each gap in the clauses' longest common subsequence, in order,
 * as [taken out, put in]. A two-sided gap is a substitution; a one-sided one was only dropped or added.
 */
function revisionGaps(a: readonly string[], b: readonly string[]): Array<[string[], string[]]> {
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: Array<[string[], string[]]> = [[[], []]];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    const gap = out[out.length - 1]!;
    if (a[i] !== undefined && a[i] === b[j]) [i, j] = (out.push([[], []]), [i + 1, j + 1]);
    else if (j >= b.length || (i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) gap[0].push(a[i++]!);
    else gap[1].push(b[j++]!);
  }
  return out.filter(([took, put]) => took.length || put.length);
}

/**
 * Whether the sentence states the struck value (v31 R-02): a number, word or
 * CJK run of the struck phrase that the quote does not also carry unstruck.
 * Until v31 any quote touching a deletion was flagged, so an honest quote of a
 * revised clause ("Setup fee: $500 $350 per site", the read tool's own text)
 * was "struck out" whatever its sentence said — and the sentence said $350.
 */
function claimStatesStruck(claim: string, struck: string, quote: string): boolean {
  const plainStruck = struck.replace(INLINE_TAG_RE, " ").trim();
  const remainder = plainStruck ? quote.replace(STRUCK_SPAN_RE, " ").replace(unnegated(plainStruck, "gi"), " ") : quote;
  const kept = new Set(tokensOf(remainder));
  const said = tokensOf(claim);
  const saidText = claim.normalize("NFKC").toLowerCase();
  const stem = (w: string) => (w.length > 5 ? w.slice(0, 5) : w);
  const keptText = remainder.normalize("NFKC").toLowerCase();
  // A struck amount restated at another scale ("$1,200,000" as "$1.2 million")
  // is the same value: compared as quantities, not spellings (Codex on #182).
  const struckQs = quantities(plainStruck, { implicit: true });
  const keptQs = quantities(remainder, { implicit: true });
  if (quantities(claim).some((q) => statedIn(q, struckQs) && !statedIn(q, keptQs))) return true;
  // The struck phrase as a whole: a revision that only adds "not" keeps every
  // struck word ("may assign this Agreement" → "may not assign this
  // Agreement"), and a sentence repeating the struck wording states it
  // (Codex on #182).
  const phrase = (t: string) => norm(t).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const struckPhrase = phrase(plainStruck);
  const hasPhrase = (t: string) => unnegated(struckPhrase, "").test(phrase(t));
  if (struckPhrase.length >= 6 && hasPhrase(claim) && !hasPhrase(remainder)) return true;
  // v31.1: a sentence stating what the revision put in, and none of what it took out,
  // does not state the deletion by a topic word the replacement only dropped.
  // Wording dropped before the first substitution is a topic ("Notice of termination"); a duty dropped after it still counts (Codex on #185).
  const gaps = revisionGaps(unitsOf(plainStruck), unitsOf(remainder));
  const firstSub = gaps.findIndex(([took, put]) => took.length && put.length);
  const claimUnits = unitsOf(claim);
  const states = (side: 0 | 1, i: number) => gaps[i]![side].length > 0 && says(claimUnits, gaps[i]![side]);
  // What a gap took out, as the sentence may reorder it: the run, a word the revision did not put back, or two CJK characters,
  // each said as such, not negated ("may not assign": neither "may" nor "assign"; 不可转让; Codex on #189).
  const cjk = (u = "") => /^[\u3400-\u9fff]$/.test(u);
  const NEG = new Set(["not", "no", "never", "cannot", "nor", "without", "t"]);
  // A modal alone is not the deleted term: "may occupy" does not restate a deleted "may assign" (Codex on #189).
  const MODALS = new Set(["may", "can", "shall", "will", "must", "should", "might", "could", "would"]);
  const affirms = (seg: string[]) =>
    claimUnits.some((_, k) => seg.every((u, i) => claimUnits[k + i] === u) && (cjk(seg[0]) ? !/[不非无未没免]/.test(claimUnits[k - 1] ?? "") : ![claimUnits[k - 1], claimUnits[k - 2], claimUnits[k + 1]].some((w) => NEG.has(w ?? ""))));
  const statesTaken = (i: number, [took, put] = gaps[i]!) =>
    states(0, i) ||
    took.some((u, k) =>
      cjk(u)
        ? cjk(took[k + 1]) && !(put.includes(u) && put.includes(took[k + 1]!)) && affirms([u, took[k + 1]!])
        : !put.includes(u) && !MINOR_WORDS.has(u) && !MODALS.has(u) && (/^\d/.test(u) || u.length > 2) && affirms([u]),
    );
  const statesPut = gaps.some((g, i) => g[0].length && states(1, i));
  if (firstSub >= 0 && statesPut && !gaps.some((g, i) => (g[1].length || i > firstSub) && statesTaken(i))) return false;
  return tokensOf(plainStruck)
    .filter((tok) => (/^[㐀-鿿]/.test(tok) ? !unnegated(tok, "").test(keptText) : !kept.has(tok)))
    .some((tok) =>
      /^[\u3400-\u9fff]/.test(tok)
        ? unnegated(tok, "").test(saidText)
        : /^\d/.test(tok)
          ? said.includes(tok)
          : said.some((w) => /^[a-z]/.test(w) && stem(w) === stem(tok)),
    );
}

export function struckOutMismatch(
  path: string | undefined,
  page: number | undefined,
  rects: readonly PdfRect[] | undefined,
  quote: string | null | undefined,
  claim: string,
): string[] {
  if (!claim || claimDisclosesStrikethrough(claim)) return [];
  const rawQuote = quote ?? "";

  const states = (struck: string) => claimStatesStruck(claim, struck, rawQuote);

  // Direct inline strikethrough markup carried inside `quote` itself — flagged
  // when the sentence states what it strikes (v31 R-02), not for the markup alone.
  for (const m of rawQuote.matchAll(STRUCK_SPAN_RE)) {
    const inner = m[1] ?? m[2] ?? "";
    if (states(inner)) return [cleanLabel(inner)];
  }

  if (!path || !page || page < 1) return [];
  const foldedQuote = foldForStrike(rawQuote);

  // 1. PDF `/StrikeOut` markup annotations overlapping the located text runs.
  const { doc, md: pageMarkdown } = pageOf(path, page);
  if (doc?.annotations?.length) {
    for (const annot of doc.annotations) {
      if (annot.page !== page || annot.subtype !== "StrikeOut") continue;
      const strikeBoxes = annot.rects && annot.rects.length > 0 ? annot.rects : [annot.rect];
      if (rects?.some((qr) => strikeBoxes.some((sr) => rectsOverlapStrikeOut(qr, sr))) && (!annot.quoted || states(annot.quoted)))
        return [cleanLabel(annot.quoted || rawQuote)];
      if (annot.quoted && states(annot.quoted)) {
        const foldedAnnot = foldForStrike(annot.quoted);
        const near = foldedQuote.includes(foldedAnnot) || foldedAnnot.includes(foldedQuote);
        if (foldedAnnot.length >= 4 && foldedQuote.length >= 4 && near) return [cleanLabel(annot.quoted)];
      }
    }
  }

  // 2. Extracted `<s>...</s>` / `~~...~~` spans on the cited page when no
  //    unstruck occurrence of the same quote exists on that page.
  if (foldedQuote.length < 2) return [];
  if (!pageMarkdown || (!pageMarkdown.includes("<") && !pageMarkdown.includes("~~"))) return [];

  const struckSpans: Array<{ raw: string; folded: string }> = [];
  STRUCK_SPAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = STRUCK_SPAN_RE.exec(pageMarkdown)) !== null) {
    const inner = m[1] ?? m[2] ?? "";
    const folded = foldForStrike(inner);
    // Catch 2-char surgical legal/financial redlines (`<s>5%</s>`, `<s>30</s>`,
    // `<s>甲方</s>`, `<s>不得</s>`) as well as >=3-char struck phrases (30.0).
    if (folded.length >= 3 || (folded.length === 2 && /[\d%‰‱一-鿿]/.test(folded))) struckSpans.push({ raw: inner, folded });
  }
  if (struckSpans.length === 0) return [];

  const overlapsBoundary = (a: string, b: string): boolean => {
    if (a.includes(b) || b.includes(a)) return true;
    const minOverlap = Math.min(a.length, b.length, 6);
    if (minOverlap < 4) return false;
    for (let len = Math.min(a.length, b.length); len >= minOverlap; len -= 1) {
      if (a.endsWith(b.slice(0, len)) || b.endsWith(a.slice(0, len))) return true;
    }
    return false;
  };

  // An elided quote (`25% … 合同生效`) is judged piece by piece (30.1).
  const unstruckFolded = foldForStrike(pageMarkdown.replace(STRUCK_SPAN_RE, " "));
  const pageFolded = foldForStrike(pageMarkdown);
  for (const piece of foldedQuote.split(/\[?(?:\.{2,}|⋯)\]?/)) {
    if (!piece || unstruckFolded.includes(piece)) continue;
    // v31 R-15: of a quote that runs on to the next page, only the words on
    // this page are judged here; a struck `30` on page 1 is not the `30` the
    // quote carries on page 2.
    const own = onThisPage(piece, pageFolded, unstruckFolded);
    if (!own || unstruckFolded.includes(own)) continue;
    const hit = struckSpans.find((s) => overlapsBoundary(own, s.folded) && states(s.raw));
    if (hit) return [cleanLabel(hit.raw)];
  }
  return [];
}

/**
 * The part of `piece` this page carries: all of it, or — for a quote across a
 * page break — the longest head or tail of it the page has (at least 4
 * characters, with or without its struck words), or "" when it has none.
 */
function onThisPage(piece: string, pageFolded: string, unstruckFolded: string): string {
  if (pageFolded.includes(piece)) return piece;
  const has = (part: string) => pageFolded.includes(part) || unstruckFolded.includes(part);
  for (let len = piece.length - 1; len >= 4; len -= 1) {
    const head = piece.slice(0, len);
    if (has(head)) return head;
    const tail = piece.slice(piece.length - len);
    if (has(tail)) return tail;
  }
  return "";
}

/**
 * Words struck out on `page` — `<s>`/`~~` spans whose wording does not also
 * stand unstruck there, and `/StrikeOut` annotations whose wording the page
 * carries once (30.1's rule, shared with `activeText`).
 */
function struckPhrases(path: string, page: number): string[] {
  const { doc, md } = pageOf(path, page);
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

function removePhrases(text: string, phrases: readonly string[]): string {
  let out = text;
  for (const phrase of phrases) {
    out = out.replace(unnegated(phrase, "g"), " ");
  }
  return out;
}

/**
 * Locate `quote` among a page's runs, and when it is not there, among the same
 * runs with the page's struck-out words taken out (v31 R-02). A text layer
 * keeps a deletion's glyphs, so an honest quote of the clause as revised
 * ("Setup fee: $350 per site") was "not on the page" while the page's runs
 * read "Setup fee: $500 $350 per site". The runs returned are the ones the
 * quote was found among: their rectangles are the page's own.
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

/** `locateAcrossPages` from `page` onto the next, with `locateOnPage`'s retry without struck-out words (v31.1). */
export function locateAcrossOnPages(
  path: string | undefined, page: number, itemsA: readonly TextItemRect[], itemsB: readonly TextItemRect[], quote: string,
): CrossPageLocated | null {
  const found = locateAcrossPages(itemsA, itemsB, quote);
  if (found || !path) return found;
  const [a, b] = [unstruckRuns(path, page, itemsA), unstruckRuns(path, page + 1, itemsB)];
  return a !== itemsA || b !== itemsB ? locateAcrossPages(a, b, quote) : null;
}

/** A page's runs with its struck-out words taken out, rectangles as they were; `items` itself when none are. */
function unstruckRuns(path: string | undefined, page: number, items: readonly TextItemRect[]): readonly TextItemRect[] {
  const phrases = path ? struckPhrases(path, page) : [];
  if (phrases.length === 0) return items;
  const out = items.map((it) => ({ ...it, text: removePhrases(it.text, phrases) }));
  return out.some((it, i) => it.text !== items[i]!.text) ? out : items;
}

/**
 * `text` without the page's struck-out wording, so a deleted figure or permission
 * cannot vouch for a claim or neutralise an active pole (30.1). Wording that also
 * stands unstruck on the page is kept.
 */
export function activeText(path: string | undefined, page: number | undefined, text: string, claim: string): string {
  if (!path || !page || !text || claimDisclosesStrikethrough(claim)) return text;
  // A `/StrikeOut` leaves its words in the text layer: only a phrase carried once is known struck.
  return removePhrases(text, struckPhrases(path, page));
}
