import { searchDocumentPages } from "../lib/document-search";
import { rankPages } from "../lib/ranked-search";

export interface AgentSearchHit {
  page: number;
  snippet: string;
  /**
   * Present on a hit found by its words rather than the phrase: the page has
   * the query's terms, not necessarily together. Absent on an exact match.
   */
  match?: "terms";
  /** The section the hit sits in, from the document's bookmarks (38.0). */
  section?: string;
}

/** A bookmark: title → page. */
export interface SearchSection {
  title: string;
  page: number;
}

/**
 * The assistant's search: every exact occurrence — and only when there is none,
 * the pages that carry the query's words, ranked by how well
 * (`ranked-search.ts`), each marked `match: "terms"`.
 *
 * Until 13.0 a query in the reader's words rather than the document's found
 * nothing at all, and the model's next move was to page through the document.
 * A query whose phrase IS on a page still gets only exact hits: looser matches
 * would be noise beside the phrase it asked for, and every hit is paid for.
 *
 * Until 38.0 those exact hits came in page order. In a 194-page RFC, "ETag"
 * is on 27 pages, and the first three returned were the table of contents and
 * two passing mentions; the section that defines it was eighth. So when the
 * phrase is on more than one page, the pages are ordered: a heading that
 * carries the phrase first, a contents page last, and between them by how
 * much of the page is about the query. The first hit on each page comes before
 * any page's second, so twelve hits are twelve places rather than one page's
 * twelve mentions.
 */
export function searchForAgent(
  pages: Array<{ page: number; text: string }>,
  query: string,
  limit = 30,
  /** The bookmark tree, when there is one: a section titled with the phrase heads it, and every hit is labelled. */
  sections: readonly SearchSection[] = [],
): AgentSearchHit[] {
  return labelSections(rawSearch(pages, query, limit, sections), sections);
}

function rawSearch(
  pages: Array<{ page: number; text: string }>,
  query: string,
  limit: number,
  sections: readonly SearchSection[],
): AgentSearchHit[] {
  const exactScan = Math.max(EXACT_SCAN, pages.length * 4);
  const exact = searchDocumentPages(pages, query, exactScan, true);
  if (exact.length === 0) {
    return rankPages(pages, query, limit, sections).map((h) => ({
      page: h.page,
      snippet: h.snippet,
      match: "terms" as const,
    }));
  }
  const byPage = new Map<number, AgentSearchHit[]>();
  for (const h of exact) {
    const list = byPage.get(h.page) ?? [];
    list.push({ page: h.page, snippet: h.snippet });
    byPage.set(h.page, list);
  }
  const ranked = rankPages(pages, query, pages.length, sections);
  const relevance = new Map(ranked.map((h) => [h.page, h.score]));
  const textOf = new Map(pages.map((p) => [p.page, p.text]));
  const q = fold(query);
  const titled = new Set(sections.filter((s) => fold(s.title).includes(q)).map((s) => s.page));
  const tier = (page: number) => {
    const text = textOf.get(page) ?? "";
    if (isContentsPage(text)) return -1;
    return titled.has(page) || headsSection(text, query) ? 1 : 0;
  };
  const order = [...byPage.keys()]
    .map((page) => ({ page, tier: tier(page), score: relevance.get(page) ?? 0 }))
    .sort((a, b) => b.tier - a.tier || b.score - a.score || a.page - b.page);
  const out: AgentSearchHit[] = [];
  for (let round = 0; out.length < limit; round += 1) {
    let added = false;
    for (const { page } of order) {
      const hit = byPage.get(page)![round];
      if (!hit) continue;
      out.push(hit);
      added = true;
      if (out.length >= limit) break;
    }
    if (!added) break;
  }
  // Supplement with non-overlapping high-scoring BM25 pages when exact hits are
  // sparse or still leave room, so paraphrased governing clauses are never hidden
  // behind a handful of incidental footnotes or ToC mentions (41.0/42.0).
  const topScore = ranked[0]?.score ?? 0;
  if (out.length < limit && topScore > 0) {
    const minScore = byPage.size < 4 ? 0 : topScore * 0.55;
    for (const h of ranked) {
      // The figure itself, written another way, is no looser a match than the pages above (57.0).
      if (byPage.has(h.page) || (h.score < minScore && !h.figure)) continue;
      out.push({ page: h.page, snippet: h.snippet, match: "terms" as const });
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Each hit's section: the last bookmark at or before its page (the deepest, when several share it). */
function labelSections(hits: AgentSearchHit[], sections: readonly SearchSection[]): AgentSearchHit[] {
  if (sections.length === 0) return hits;
  const sorted = [...sections].sort((a, b) => a.page - b.page);
  return hits.map((h) => {
    let found: SearchSection | undefined;
    for (const s of sorted) {
      if (s.page > h.page) break;
      found = s;
    }
    return found ? { ...h, section: found.title.slice(0, 120) } : h;
  });
}

/** Floor for exact hits scanned before ordering; scaled with document length above. */
const EXACT_SCAN = 500;

const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** How a heading line can open before folding: `#`, a digit or 第, full-width forms included. */
const HEADING_START = /^\s*(?:[#＃\d０-９]|第)/;

/** A heading line carrying the phrase: Markdown `#`, or a numbered heading (`8.8.3. ETag`, `第三回：…`) standing alone. */
export function headsSection(text: string, query: string): boolean {
  const q = fold(query);
  if (!q) return false;
  for (const raw of text.split("\n")) {
    // Only a line opening like a heading is folded: folding every line of every hit page is the cost.
    if (!HEADING_START.test(raw)) continue;
    const line = fold(raw);
    if (!line.includes(q) || line.length > q.length + 80) continue;
    if (/^#{1,6} /.test(line)) return true;
    if (/^(?:\d+\.)+\d*\.? \S/.test(line) || /^第.{1,5}[章节節回条條部篇]/.test(line)) return true;
  }
  return false;
}

/** A table of contents: most of its lines are numbered entries or end in a page number after leaders. */
export function isContentsPage(text: string): boolean {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 8) return false;
  const entries = lines.filter(
    (l) => /^(?:\d+\.)+\d*\.?\s+\S.{0,90}$/.test(l) || /(?:\.{3,}|…{2,}|\s{3,})\s*\d{1,4}$/.test(l) || /^(?:appendix|附录|附錄)\b/i.test(l),
  );
  return entries.length / lines.length >= 0.6;
}
