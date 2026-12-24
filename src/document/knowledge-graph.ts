/**
 * Zero-LLM deterministic Document Knowledge Graph (42.0).
 *
 * Built lazily on-device in a few milliseconds from extracted page text and
 * bookmarks (0 LLM calls, 0 extra model bytes):
 *   1. Defined-Term Glossary ("Term" means…, 以下简称“…”);
 *   2. Cross-Reference & Override Reverse Index (Section X.Y, Schedule C,
 *      Note 14, 第X条, flagging explicit override phrases like "Notwithstanding
 *      Section 4.1" or "除第X条另有约定外");
 *   3. Table Catalog (page, nearest heading/caption, unit banner, header row).
 */
import type { PageText } from "../lib/types";

export interface DefinedTermEntry {
  term: string;
  page: number;
  snippet: string;
}

export interface CrossRefEntry {
  target: string;
  fromPage: number;
  override: boolean;
  /**
   * Set on an override whose referring clause wins ("Notwithstanding Section
   * 4", "supersedes Section 4", 尽管第4条): the reader of Section 4 should
   * know. Unset when the target wins ("Subject to Section 4", "Section 4
   * shall prevail", 除第4条…外, 以第4条为准) — there the referring clause
   * gives way, and Section 4 is not overridden (47.0).
   */
  referrerPrevails?: true;
  snippet: string;
}

export interface TableCatalogEntry {
  page: number;
  title?: string;
  banner?: string;
  columns: string[];
}

export interface DocumentKnowledgeGraph {
  definitions: DefinedTermEntry[];
  /** Normalized section/schedule/article label -> anchor page where it is headed. */
  anchors: Map<string, number>;
  /**
   * The same, for what the reader is shown (47.1.0): a bookmark, else a line
   * that looks like a heading — short, not continuing in lowercase ("Section
   * 4 of this Agreement…", "Section 4 below"), not on a contents page. The
   * agent keeps `anchors`, which takes the first mention of any kind.
   */
  readerAnchors: Map<string, number>;
  /** Normalized section/schedule/article label -> pages referencing or overriding it. */
  referencesByTarget: Map<string, CrossRefEntry[]>;
  tables: TableCatalogEntry[];
  overrideCount: number;
}

export interface PageCrossRefHints {
  definedTerms?: Array<{ term: string; page: number }>;
  referencedOrOverriddenBy?: Array<{ target: string; page: number; override?: true }>;
}

const MAX_DEFINITIONS = 120;
const MAX_TABLES = 40;
const MAX_REFS_PER_TARGET = 12;

const EN_DEF_QUOTE_RE =
  /[“"']([A-Z][A-Za-z0-9\s\-/&]{1,42})[”"']\s+(?:means|shall\s+mean|refers\s+to|is\s+defined\s+as|has\s+the\s+meaning)\b/g;
const EN_DEF_PAREN_RE =
  /\(\s*(?:each,?\s+)?(?:the\s+|an?\s+|hereinafter\s+(?:referred\s+to\s+as\s+)?)?[“"']([A-Z][A-Za-z0-9\s\-/&]{1,42})[”"']\s*\)/g;
const ZH_DEF_RE =
  /(?:以下(?:简称|统称|称为)|本(?:协议|合同|报告|办法|条款)所称)\s*[“"「『]([^”"」』\n]{2,24})[”"」』]|[“"「『]([^”"」』\n]{2,24})[”"」』]\s*(?:是指|系指|指代|定义为|指(?![定出导示明]))/g;

/**
 * A reference label. The keyword is matched in any case; the label is a
 * number, an UPPERCASE roman numeral, or ONE UPPERCASE letter (v42.1). With
 * `/i` on the whole pattern, "see note a" and "the table I prepared" were
 * references — a lowercase letter is a word, not a label. A letter or roman
 * label also needs a capitalised keyword (`Note A`, `Table IV`); a numbered
 * one does not (`section 3`). See `isReferenceLabel`.
 */
const REF_LABEL_EN_RE =
  /\b((?:[Ss]ection|SECTION|[Ss]ec\.|SEC\.|[Aa]rticle|ARTICLE|[Cc]lause|CLAUSE|[Ss]chedule|SCHEDULE|[Ee]xhibit|EXHIBIT|[Aa]ppendix|APPENDIX|[Aa]nnex|ANNEX|[Nn]ote|NOTE|[Tt]able|TABLE))\s+(\d+(?:\.\d+)*|[IVX]{1,6}(?![A-Za-z])|[A-Z](?![A-Za-z]))/g;
const REF_LABEL_ZH_RE =
  /(第\s*(?:[一二三四五六七八九十百零〇]+|\d+(?:\.\d+)*)\s*[条章节款]|附[件表录]\s*[一二三四五六七八九十\dA-Z]+)/g;

function isReferenceLabel(keyword: string, label: string): boolean {
  if (/^\d/.test(label)) return true;
  return /^[A-Z]/.test(keyword);
}

/**
 * True override constructions, bound to the one reference they govern (v42.1).
 *
 * 42.0 flagged every reference within ±80 characters of any of "modify",
 * "amends", "subject to", 修订, 变更 or 除…外 — so "We may modify Section 3"
 * and a clause that merely mentioned an amendment beside three references
 * marked all three as overrides. An override is a precedence rule, and its
 * wording sits right against the reference it ranks: the text immediately
 * before it (`notwithstanding Section 4`, `subject to Section 4`, `except as
 * otherwise provided in Section 4`, `除第4条…外`, `以第4条…为准`) or
 * immediately after it (`… conflict …, Section 4 shall prevail`, `第4条优先`).
 */
const OVERRIDE_BEFORE_EN_RE =
  /\b(?:notwithstanding\s+(?:anything\s+(?:to\s+the\s+contrary\s+)?(?:in|contained\s+in)\s+)?|subject\s+to\s+|except\s+as\s+(?:otherwise\s+)?(?:provided|set\s+forth|stated|specified)\s+(?:in|under|by)\s+|(?:supersedes?|overrides?|prevails?\s+over|shall\s+prevail\s+over)\s+)(?:the\s+(?:provisions?|terms?)\s+of\s+)?$/i;
/** "does not override Section 4", "without superseding …": no rank at all. */
const OVERRIDE_NEGATED_EN_RE = /\b(?:not|never|nor|neither|cannot|no\s+longer|without)\s+(?:\w+ly\s+)?(?:be\s+)?$/i;
/** "Section 4 of the Securities Act": another document's section. */
const EXTERNAL_REF_EN_RE =
  /^\s*(?:\([^)]{1,8}\)\s*)*(?:of|under|in)\s+(?:the\s+)?(?:[A-Z][\w.'’&-]*\s+(?:(?:of|and|for|on)\s+(?:the\s+)?)?){0,8}(?:Act|Code|Law|Statute|Regulations?|Directive|Rules|Constitution|Treaty|Convention)\b/;
const OVERRIDE_CONFLICT_EN_RE = /\b(?:conflicts?|inconsisten(?:cy|cies|t)|discrepanc(?:y|ies))\b/i;
const OVERRIDE_AFTER_EN_RE = /^\s*(?:of\s+[^.;]{0,30}?\s*)?(?:shall|will)\s+(?:prevail|govern|control)\b|^\s*(?:prevails|governs|controls)\b/i;
const OVERRIDE_BEFORE_ZH_RE = /(?:除|以|尽管(?:有)?)(?:本(?:协议|合同|条款))?\s*$/;

function overridesReference(text: string, index: number, matchLen: number, zh: boolean): boolean {
  // Same sentence only: a precedence rule does not reach across a full stop.
  const before = text.slice(Math.max(0, index - 80), index);
  const sentenceStart = Math.max(before.lastIndexOf("."), before.lastIndexOf("。"), before.lastIndexOf(";"), before.lastIndexOf("；"));
  const sentenceBefore = sentenceStart >= 0 ? before.slice(sentenceStart + 1) : before;
  const after = text.slice(index + matchLen, index + matchLen + 60);
  if (zh) {
    const lead = OVERRIDE_BEFORE_ZH_RE.exec(sentenceBefore)?.[0]?.trim() ?? "";
    if (!lead) return /^\s*(?:的)?(?:规定|约定)?\s*优先/.test(after);
    if (lead.startsWith("除")) return /^\s*(?:的)?(?:另有(?:约定|规定)|规定|约定)?(?:的(?:情形|事项))?\s*外/.test(after);
    if (lead.startsWith("以")) return /^\s*(?:的)?(?:规定|约定)?\s*为准/.test(after);
    return /^\s*(?:的)?(?:规定|约定)/.test(after);
  }
  if (EXTERNAL_REF_EN_RE.test(after)) return false;
  const lead = OVERRIDE_BEFORE_EN_RE.exec(sentenceBefore);
  if (lead) return !OVERRIDE_NEGATED_EN_RE.test(sentenceBefore.slice(0, lead.index));
  return OVERRIDE_CONFLICT_EN_RE.test(sentenceBefore) && OVERRIDE_AFTER_EN_RE.test(after);
}

/**
 * The lead words that rank the referring clause above the reference. Only the
 * construction right against the reference counts (47.1.0): in
 * "Notwithstanding anything to the contrary herein, but subject to Section 4"
 * and "supersedes all prior agreements, except as provided in Section 4" the
 * lead is "subject to" / "except as provided in", and Section 4 wins even
 * though a prevail word appears earlier in the sentence.
 */
const REFERRER_PREVAILS_LEAD_EN_RE = /^(?:notwithstanding|supersedes?|overrides?|prevails?\s+over|shall\s+prevail\s+over)\b/i;
const REFERRER_PREVAILS_ZH_RE = /尽管(?:有)?(?:本(?:协议|合同|条款))?\s*$/;

/** For an override: true when the referring clause, not the referenced one, prevails. */
function referrerPrevails(text: string, index: number, zh: boolean): boolean {
  const before = text.slice(Math.max(0, index - 80), index);
  const cut = Math.max(before.lastIndexOf("."), before.lastIndexOf("。"), before.lastIndexOf(";"), before.lastIndexOf("；"));
  const sentenceBefore = cut >= 0 ? before.slice(cut + 1) : before;
  if (zh) return REFERRER_PREVAILS_ZH_RE.test(sentenceBefore);
  // The lead `OVERRIDE_BEFORE_EN_RE` binds to this reference; with none (the
  // "… Section 4 shall prevail" form), the reference wins.
  const lead = OVERRIDE_BEFORE_EN_RE.exec(sentenceBefore)?.[0].trim() ?? "";
  return REFERRER_PREVAILS_LEAD_EN_RE.test(lead);
}

const UNIT_BANNER_RE =
  /\((?:[^)\n]{0,40}\b(?:in\s+(?:(?:\$|US\$|USD|€|EUR|£|GBP|¥|RMB|CNY)\s+)?(?:thousands|millions|billions)|(?:\$|US\$|USD|€|EUR|£|GBP)\s+in\s+(?:thousands|millions|billions))\b[^)\n]{0,40})\)|单位\s*[：:]\s*(?:人民币\s*)?(?:千元|万元|亿元|元)/i;

export const HEADING_ANCHOR_LINE_RE =
  /^\s*(?:#{1,6}\s+)?(?:\*\*)?\s*((?:Section|Sec\.|Article|Clause|Schedule|Exhibit|Appendix|Annex|Note)\s+(?:\d+(?:\.\d+)*|[IVX]{1,6}|[A-Z])|第\s*(?:[一二三四五六七八九十百零〇]+|\d+(?:\.\d+)*)\s*[条章节]|附[件表录]\s*[一二三四五六七八九十\dA-Z]+)(?:\b|[\s.:：\-—]|$)/i;

const READER_HEADING_MAX_CHARS = 80;
const CONTENTS_TITLE_RE = /^\s*(?:#{1,6}\s+)?(?:\*\*)?\s*(?:table\s+of\s+contents|contents|目\s*录)\s*(?:\*\*)?\s*$/im;
const DOT_LEADER_RE = /(?:\.{3,}|…+|·{3,})\s*\d+\s*$/;

/** A contents page: titled so, or three or more dot-leader entries. */
export function isContentsPage(text: string, lines: readonly string[]): boolean {
  if (CONTENTS_TITLE_RE.test(text)) return true;
  let leaders = 0;
  for (const l of lines) if (DOT_LEADER_RE.test(l) && ++leaders >= 3) return true;
  return false;
}

/**
 * A line the reader would call a heading, given it starts with a section label
 * (`hm` from `HEADING_ANCHOR_LINE_RE`): short, its title (if any) not running
 * on in lowercase as prose does ("of this Agreement", "below", "hereof"), not
 * ending mid-sentence, no dot leader to a page number.
 */
export function isReaderHeading(line: string, hm: RegExpExecArray): boolean {
  const bare = line.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim();
  if (bare.length > READER_HEADING_MAX_CHARS) return false;
  if (DOT_LEADER_RE.test(bare)) return false;
  const rest = line.slice(hm.index + hm[0].length).replace(/\*\*/g, "").replace(/^[\s.:：\-—]+/, "").trim();
  if (!rest) return true;
  if (/^[a-z]/.test(rest)) return false;
  return !/[,;，；、]$/.test(rest);
}

function normalizeRefLabel(raw: string): string {
  const s = raw.normalize("NFKC").trim().replace(/\s+/g, " ");
  const en = /^(?:sec\.?|section)\s+(.+)$/i.exec(s);
  if (en) return `section ${en[1]!.toLowerCase()}`;
  const zh = /^第\s*([一二三四五六七八九十百零〇\d.]+)\s*([条章节款])$/.exec(s);
  if (zh) return `第${zh[1]}${zh[2]}`;
  return s.toLowerCase();
}

function compactSnippet(text: string, at: number, len: number): string {
  const start = Math.max(0, at - 36);
  const end = Math.min(text.length, at + len + 72);
  return text.slice(start, end).replace(/(^|\n)#{1,6}\s+/g, "$1").replace(/\s+/g, " ").trim().slice(0, 140);
}

const graphCache = new WeakMap<readonly PageText[], DocumentKnowledgeGraph>();

export function buildKnowledgeGraph(
  pages: readonly PageText[],
  outline: ReadonlyArray<{ title: string; page: number }> = [],
): DocumentKnowledgeGraph {
  const cached = graphCache.get(pages);
  if (cached) return cached;

  const definitions: DefinedTermEntry[] = [];
  const seenDefs = new Set<string>();
  const anchors = new Map<string, number>();
  const readerAnchors = new Map<string, number>();
  const referencesByTarget = new Map<string, CrossRefEntry[]>();
  const tables: TableCatalogEntry[] = [];
  let overrideCount = 0;

  // Seed section anchors from outline bookmarks first.
  for (const h of outline) {
    const m = HEADING_ANCHOR_LINE_RE.exec(h.title);
    if (m?.[1]) {
      const key = normalizeRefLabel(m[1]);
      if (!anchors.has(key)) anchors.set(key, h.page);
      if (!readerAnchors.has(key)) readerAnchors.set(key, h.page);
    }
  }

  for (const p of pages) {
    const text = p.text;
    if (!text || text.trim().length < 8) continue;

    // 1. Defined terms
    if (definitions.length < MAX_DEFINITIONS) {
      const addDef = (rawTerm: string, index: number, matchLen: number) => {
        const term = rawTerm.trim().replace(/\s+/g, " ");
        if (term.length < 2 || term.length > 42) return;
        const norm = term.toLowerCase();
        if (seenDefs.has(norm) || definitions.length >= MAX_DEFINITIONS) return;
        seenDefs.add(norm);
        definitions.push({
          term,
          page: p.page,
          snippet: compactSnippet(text, index, matchLen),
        });
      };
      for (const m of text.matchAll(EN_DEF_QUOTE_RE)) addDef(m[1]!, m.index!, m[0].length);
      for (const m of text.matchAll(EN_DEF_PAREN_RE)) addDef(m[1]!, m.index!, m[0].length);
      for (const m of text.matchAll(ZH_DEF_RE)) addDef(m[1] ?? m[2]!, m.index!, m[0].length);
    }

    // 2. Heading anchors + Table catalog per line
    const lines = text.split("\n");
    const contentsPage = isContentsPage(text, lines);
    let lastHeading: string | undefined;
    let lastBanner: string | undefined;
    let tableAddedOnPage = false;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!.trim();
      if (!line) continue;
      const hm = HEADING_ANCHOR_LINE_RE.exec(line);
      if (hm?.[1]) {
        const key = normalizeRefLabel(hm[1]);
        if (!anchors.has(key)) anchors.set(key, p.page);
        if (!contentsPage && !readerAnchors.has(key) && isReaderHeading(line, hm)) readerAnchors.set(key, p.page);
        lastHeading = line.replace(/^#+\s*/, "").replace(/\*\*/g, "").slice(0, 80);
      } else if (/^#{1,4}\s+\S/.test(line)) {
        lastHeading = line.replace(/^#+\s*/, "").slice(0, 80);
      }
      const bm = UNIT_BANNER_RE.exec(line);
      if (bm) lastBanner = bm[0].slice(0, 60);

      // Markdown table detection: header row + separator row `| --- |`
      if (
        !tableAddedOnPage &&
        tables.length < MAX_TABLES &&
        line.startsWith("|") &&
        i + 1 < lines.length &&
        /^\|?\s*:?-{2,}:?\s*\|/.test(lines[i + 1]!.trim())
      ) {
        const cols = line
          .split("|")
          .map((c) => c.trim())
          .filter(Boolean)
          .slice(0, 8);
        if (cols.length >= 2) {
          tables.push({
            page: p.page,
            ...(lastHeading ? { title: lastHeading } : {}),
            ...(lastBanner ? { banner: lastBanner } : {}),
            columns: cols,
          });
          tableAddedOnPage = true;
        }
      }
    }

    // 3. Cross-references and explicit overrides
    const recordRef = (rawLabel: string, index: number, matchLen: number, zh: boolean) => {
      const key = normalizeRefLabel(rawLabel);
      const isOverride = overridesReference(text, index, matchLen, zh);
      const wins = isOverride && referrerPrevails(text, index, zh);
      let list = referencesByTarget.get(key);
      if (!list) {
        list = [];
        referencesByTarget.set(key, list);
      }
      if (list.some((r) => r.fromPage === p.page)) {
        if (isOverride) {
          const existing = list.find((r) => r.fromPage === p.page);
          if (existing && !existing.override) {
            existing.override = true;
            overrideCount += 1;
          }
          if (existing && wins) existing.referrerPrevails = true;
        }
        return;
      }
      if (list.length >= MAX_REFS_PER_TARGET) return;
      if (isOverride) overrideCount += 1;
      list.push({
        target: key,
        fromPage: p.page,
        override: isOverride,
        ...(wins ? { referrerPrevails: true as const } : {}),
        snippet: compactSnippet(text, index, matchLen),
      });
    };

    for (const m of text.matchAll(REF_LABEL_EN_RE)) {
      if (!isReferenceLabel(m[1]!, m[2]!)) continue;
      recordRef(`${m[1]} ${m[2]}`, m.index!, m[0].length, false);
    }
    for (const m of text.matchAll(REF_LABEL_ZH_RE)) {
      recordRef(m[1]!, m.index!, m[0].length, true);
    }
  }

  const graph: DocumentKnowledgeGraph = {
    definitions,
    anchors,
    readerAnchors,
    referencesByTarget,
    tables,
    overrideCount,
  };
  graphCache.set(pages, graph);
  return graph;
}

/**
 * Compact cross-reference and defined-term hints to attach when `read()`
 * returns `pages`: tells the agent where terms used on those pages are defined,
 * and whether later pages override or cross-reference the sections being read.
 */
export function pageCrossRefHints(
  graph: DocumentKnowledgeGraph,
  carriedPages: readonly { page: number; text: string }[],
): PageCrossRefHints | undefined {
  if (carriedPages.length === 0) return undefined;
  const carriedSet = new Set(carriedPages.map((p) => p.page));
  const combinedText = carriedPages.map((p) => p.text).join("\n");

  const definedTerms: Array<{ term: string; page: number }> = [];
  for (const d of graph.definitions) {
    if (carriedSet.has(d.page)) continue;
    if (d.term.length >= 3 && combinedText.includes(d.term)) {
      definedTerms.push({ term: d.term, page: d.page });
      if (definedTerms.length >= 6) break;
    }
  }

  const referencedOrOverriddenBy: Array<{ target: string; page: number; override?: true }> = [];
  const seenTargets = new Set<string>();
  for (const [target, anchorPage] of graph.anchors) {
    if (!carriedSet.has(anchorPage)) continue;
    const refs = graph.referencesByTarget.get(target);
    if (!refs) continue;
    // Surface explicit overrides first, then other cross-references.
    const ordered = [...refs].sort((a, b) => Number(b.override) - Number(a.override) || a.fromPage - b.fromPage);
    for (const r of ordered) {
      if (carriedSet.has(r.fromPage)) continue;
      const sig = `${target}@${r.fromPage}`;
      if (seenTargets.has(sig)) continue;
      seenTargets.add(sig);
      referencedOrOverriddenBy.push({
        target,
        page: r.fromPage,
        ...(r.override ? { override: true as const } : {}),
      });
      if (referencedOrOverriddenBy.length >= 6) break;
    }
    if (referencedOrOverriddenBy.length >= 6) break;
  }

  if (definedTerms.length === 0 && referencedOrOverriddenBy.length === 0) return undefined;
  return {
    ...(definedTerms.length > 0 ? { definedTerms } : {}),
    ...(referencedOrOverriddenBy.length > 0 ? { referencedOrOverriddenBy } : {}),
  };
}

/**
 * The definition a search query names (47.0): the query, without quotes, is a
 * defined term — case and width ignored, the whole term, nothing fuzzy. A
 * reader who types "Material Adverse Effect" wants the clause that says what
 * it means before the forty places that use it.
 */
export function definitionFor(graph: DocumentKnowledgeGraph, query: string): DefinedTermEntry | null {
  const key = foldTerm(query.replace(/^[\s“”"'「『]+|[\s“”"'」』]+$/g, ""));
  if (key.length < 2) return null;
  return graph.definitions.find((d) => foldTerm(d.term) === key) ?? null;
}

function foldTerm(s: string): string {
  return s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export interface SectionOverride {
  /** The normalised label of the overridden section, as the reference wrote it. */
  target: string;
  /** The page whose text overrides it. */
  page: number;
}

const overrideCache = new WeakMap<DocumentKnowledgeGraph, Map<number, SectionOverride[]>>();

/**
 * Overrides by the page the overridden section is headed on (47.0): reading
 * Section 4, the reader learns that page 31 says "notwithstanding Section 4".
 * Only clauses that win over the section count (`referrerPrevails`).
 * A section that overrides itself on its own page says nothing new.
 */
export function overridesByAnchorPage(graph: DocumentKnowledgeGraph): Map<number, SectionOverride[]> {
  const cached = overrideCache.get(graph);
  if (cached) return cached;
  const byPage = new Map<number, SectionOverride[]>();
  for (const [target, refs] of graph.referencesByTarget) {
    // Shown to the reader: a bookmark or a heading-like line, never a
    // wrapped prose line or a contents entry that happens to start "Section 4".
    const anchor = graph.readerAnchors.get(target);
    if (anchor === undefined) continue;
    for (const ref of refs) {
      // Only where the referring clause wins: "Subject to Section 4" on page 12
      // ranks Section 4 above page 12, and saying "overridden on p. 12" beside
      // Section 4 would tell the reader the opposite.
      if (!ref.override || !ref.referrerPrevails || ref.fromPage === anchor) continue;
      const list = byPage.get(anchor) ?? [];
      if (!list.some((o) => o.page === ref.fromPage)) list.push({ target, page: ref.fromPage });
      byPage.set(anchor, list);
    }
  }
  for (const list of byPage.values()) list.sort((a, b) => a.page - b.page);
  overrideCache.set(graph, byPage);
  return byPage;
}
