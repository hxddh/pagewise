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

const REF_LABEL_EN_RE =
  /\b(Section|Sec\.|Article|Clause|Schedule|Exhibit|Appendix|Annex|Note|Table)\s+(\d+(?:\.\d+)*|[IVX]{1,6}|[A-Z](?=\b|\s|[.,;:)]))/gi;
const REF_LABEL_ZH_RE =
  /(第\s*(?:[一二三四五六七八九十百零〇]+|\d+(?:\.\d+)*)\s*[条章节款]|附[件表录]\s*[一二三四五六七八九十\dA-Z]+)/g;

const OVERRIDE_CONTEXT_RE =
  /\b(?:notwithstanding|subject\s+to|except\s+as\s+(?:otherwise\s+)?(?:provided|set\s+forth|stated)|supersedes?|amends?|modif(?:y|ies|ied)|overrides?|prevails?\s+over|in\s+lieu\s+of)\b|除.{0,16}(?:另有约定|另有规定|外)|尽管.{0,16}(?:规定|约定)|优先适用|修订|替代|变更/i;

const UNIT_BANNER_RE =
  /\((?:[^)\n]{0,40}\b(?:in\s+(?:(?:\$|US\$|USD|€|EUR|£|GBP|¥|RMB|CNY)\s+)?(?:thousands|millions|billions)|(?:\$|US\$|USD|€|EUR|£|GBP)\s+in\s+(?:thousands|millions|billions))\b[^)\n]{0,40})\)|单位\s*[：:]\s*(?:人民币\s*)?(?:千元|万元|亿元|元)/i;

const HEADING_ANCHOR_LINE_RE =
  /^\s*(?:#{1,6}\s+)?(?:\*\*)?\s*((?:Section|Sec\.|Article|Clause|Schedule|Exhibit|Appendix|Annex|Note)\s+(?:\d+(?:\.\d+)*|[IVX]{1,6}|[A-Z])|第\s*(?:[一二三四五六七八九十百零〇]+|\d+(?:\.\d+)*)\s*[条章节]|附[件表录]\s*[一二三四五六七八九十\dA-Z]+)(?:\b|[\s.:：\-—]|$)/i;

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
  return text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 140);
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
  const referencesByTarget = new Map<string, CrossRefEntry[]>();
  const tables: TableCatalogEntry[] = [];
  let overrideCount = 0;

  // Seed section anchors from outline bookmarks first.
  for (const h of outline) {
    const m = HEADING_ANCHOR_LINE_RE.exec(h.title);
    if (m?.[1]) {
      const key = normalizeRefLabel(m[1]);
      if (!anchors.has(key)) anchors.set(key, h.page);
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
    const recordRef = (rawLabel: string, index: number, matchLen: number) => {
      const key = normalizeRefLabel(rawLabel);
      const windowStart = Math.max(0, index - 80);
      const windowEnd = Math.min(text.length, index + matchLen + 80);
      const ctx = text.slice(windowStart, windowEnd);
      const isOverride = OVERRIDE_CONTEXT_RE.test(ctx);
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
        }
        return;
      }
      if (list.length >= MAX_REFS_PER_TARGET) return;
      if (isOverride) overrideCount += 1;
      list.push({
        target: key,
        fromPage: p.page,
        override: isOverride,
        snippet: compactSnippet(text, index, matchLen),
      });
    };

    for (const m of text.matchAll(REF_LABEL_EN_RE)) {
      recordRef(`${m[1]} ${m[2]}`, m.index!, m[0].length);
    }
    for (const m of text.matchAll(REF_LABEL_ZH_RE)) {
      recordRef(m[1]!, m.index!, m[0].length);
    }
  }

  const graph: DocumentKnowledgeGraph = {
    definitions,
    anchors,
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
