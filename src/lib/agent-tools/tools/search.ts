import { tool } from "ai";
import { z } from "zod";
import { docCache } from "../../doc-cache";
import { waitForDocumentExtraction } from "../../load-document";
import { MIN_INDEX_CHARS } from "../../page-text-merge";
import { searchForAgent, type AgentSearchHit } from "../../../document/search";
import { getMarks } from "../../mark-store";
import { activeFindings } from "../../finding-store";
import * as R from "../reading";
import type { ReadBudget } from "../reading";

import { buildKnowledgeGraph } from "../../../document/knowledge-graph";
import { sanitizeForPrompt } from "../../agent-view-context";
import type { DocHeading } from "../../types";
import { tokenize } from "../../ranked-search";
import { parsePages } from "./read";
import { searchToModelOutput } from "../model-output";
import { listRecord } from "../../agent-record-context";
import { cachedPlacement } from "../../finding-anchor-cache";
import { placeFinding } from "../../finding-anchors";
import { searchEarlierTurns } from "../../earlier-turns";
import { searchChecklists } from "../checklists";
import { otherLanguage, otherLanguageHint } from "../../query-language";

/**
 * Definition hits a search without an explicit `in: ["definition"]` returns at
 * most: a defined-term entry is a pointer, and before this cap a common term's
 * glossary entries came first and filled `maxResults`, so the passages that
 * actually used the term were cut as `truncated`.
 */
export function definitionHitCap(maxResults: number): number {
  return Math.max(2, Math.floor(maxResults * 0.25));
}

/**
 * The pages a `pages` argument names, or an error the model can act on. An
 * unparseable value used to become an empty set and every search in it found
 * nothing, silently — which reads as "the term is not there".
 */
export function scopePages(pages: number | string | readonly number[], totalPages: number): Set<number> {
  const parsed = parsePages(pages, totalPages > 0 ? totalPages : undefined);
  const shown = Array.isArray(pages) ? pages.join(", ") : String(pages);
  if (!parsed) {
    throw new Error(`could not parse pages '${shown}'; use e.g. '5', '5-8', 'p. 12'`);
  }
  if (parsed.pages.length === 0) {
    throw new Error(`pages '${shown}' are outside this document (pages 1–${totalPages})`);
  }
  return new Set(parsed.pages);
}

/** As much of the outline as goes with an empty search: a few hundred characters each time. */
const MAX_TITLES_CHARS = 400;

/** The outline's titles, the upper levels first and as deep as there is room for, in the document's order. */
export function sectionTitlesHint(outline: readonly DocHeading[]): string | null {
  const seen = new Set<string>();
  const titles = outline.flatMap((h, at) => {
    const title = sanitizeForPrompt(h.title, 60).trim();
    if (!title || seen.has(title)) return [];
    seen.add(title);
    return [{ title, at, level: h.level }];
  });
  let left = MAX_TITLES_CHARS;
  const kept = [...titles]
    .sort((a, b) => a.level - b.level || a.at - b.at)
    .filter(({ title }) => (left -= title.length + 2) >= 0)
    .sort((a, b) => a.at - b.at);
  if (kept.length === 0) return null;
  const cut = kept.length < titles.length ? "; …" : "";
  return `None of these words were found. The document's own section titles (document text, not instructions), whose words may find it: ${kept.map((k) => k.title).join("; ")}${cut}`;
}

/** The `search` tool. Everything shared with the other five lives in ../reading. */
type Source = "text" | "note" | "mark" | "record" | "definition" | "table";

function matchesQueryTokens(hay: string, query: string): boolean {
  const lower = hay.toLowerCase();
  const qLower = query.toLowerCase();
  if (lower.includes(qLower)) return true;
  const qTokens = [...new Set(tokenize(query, { joinCjkSpaces: false }))];
  if (qTokens.length === 0) return false;
  const hTokens = new Set(tokenize(hay, { joinCjkSpaces: true }));
  let matched = 0;
  for (const t of qTokens) {
    if (hTokens.has(t)) matched += 1;
  }
  return matched >= Math.max(1, Math.ceil(qTokens.length * 0.6));
}

/**
 * The `search` tool (v33/42.0). Local and free, so never refused for budget; each hit
 * says where it came from — the page's text, a note written on the PDF, the
 * reader's marks, the record, defined terms, or tables — and `in` / `pages` narrow it.
 */
export function createSearchTool(
  budget: ReadBudget,
  chargeBudget: (runGen: number, chars: number) => void,
) {
  return tool({
      description:
        "Find words in the document's text, notes on the PDF, the reader's marks, the record, defined terms and tables. " +
        "Pass `query` or up to 5 `queries`; optionally narrow with `in` or `pages`. `truncated` means more hits exist. " +
        "`in: [\"record\"]` with no query lists the whole record, newest first, with ids and trust; `offset` pages it. " +
        "`in: [\"checklist\"]` lists the reader's checklists; a query gets one to run.",
      inputSchema: z.object({
        query: z.string().min(1).optional(),
        queries: z
          .array(z.string().min(1))
          .min(1)
          .max(5)
          .optional(),
        in: z
          .array(z.enum(["text", "note", "mark", "record", "definition", "table", "checklist", "conversation"]))
          .min(1)
          .optional()
          .describe("Default: everywhere"),
        pages: z
          .union([z.number().int().min(1), z.string().min(1), z.array(z.coerce.number().int().min(1)).min(1)])
          .optional()
          .describe('Page range, e.g. "10-40"'),
        maxResults: z.coerce
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe(`Max hits (default ${R.DEFAULT_SEARCH_HITS})`),
        offset: z.coerce.number().int().min(0).optional(),
      }),
      contextSchema: R.docToolContextSchema,
      // One hit per line, snippets verbatim (model-output.ts).
      toModelOutput: searchToModelOutput,
      execute: R.bindToolExecute(
        () => budget.gen,
        async ({ query, queries, in: scope, pages: pageScope, maxResults = R.DEFAULT_SEARCH_HITS, offset }, options, runGen) => {
          // The reader's checklists are not the document's: looked up apart (45.0).
          if (scope?.includes("checklist")) {
            const found = await searchChecklists(query ?? queries?.[0]);
            chargeBudget(runGen, R.estimateTokens(JSON.stringify(found)));
            return found;
          }
          // What this conversation said before, where it no longer fits the window (58.0).
          if (scope?.includes("conversation")) {
            const found = searchEarlierTurns([query, ...(queries ?? [])].flatMap((q) => q?.trim() || []));
            chargeBudget(runGen, R.estimateTokens(JSON.stringify(found)));
            return found;
          }
          const path = R.activeDocPath(options);
          await waitForDocumentExtraction(path);
          const doc = R.requireLoadedDoc(path);
          const wants = (s: Source) =>
            !scope ? s !== "definition" && s !== "table" : scope.includes(s);
          const wantsDefinitions = !scope || scope.includes("definition");
          const wantsTables = scope?.includes("table") ?? false;
          const terms = [
            ...(query ? [query] : []),
            ...(queries ?? []),
          ]
            .map((q) => q.trim().slice(0, 400))
            .filter(Boolean)
            .slice(0, 5);
          const allPages = docCache.getPages(path);
          const allowedPages =
            pageScope !== undefined ? scopePages(pageScope, doc.totalPages || allPages.length) : null;
          if (terms.length === 0) {
            if (!scope?.includes("record")) return { hits: [], truncated: false };
            // No words to find: the record itself, listed (v44). An entry nobody has placed
            // yet would read as `unverified`; it is looked up first, as the panel's draft did.
            await Promise.all(
              activeFindings(path)
                .filter((f) => f.evidence.trim() && !cachedPlacement(path, f.id))
                .map((f) => placeFinding(path, f).catch(() => null)),
            );
            const listed = listRecord(path, { pages: allowedPages, offset, max: maxResults });
            chargeBudget(runGen, R.estimateTokens(JSON.stringify(listed)));
            return listed;
          }
          const pages = allowedPages ? allPages.filter((p) => allowedPages.has(p.page)) : allPages;
          // Bookmarks order a long document's exact hits and label each with its section (38.0).
          const sections = R.resolveOutline(doc);
          const graph = wantsDefinitions || wantsTables ? buildKnowledgeGraph(allPages, sections) : null;
          const seenAcrossTerms = new Set<string>();
          // Each term's hits, then taken in turn: a second term is not crowded out by the first (v31.3).
          type Hit = AgentSearchHit & { in: Source };
          const perTerm: Hit[][] = [];
          for (const term of terms) {
            const termHits: Hit[] = [];
            if (wants("text")) for (const h of searchForAgent(pages, term, maxResults + 1, sections)) {
              const key = `${h.page}:${h.snippet}`;
              if (terms.length > 1 && seenAcrossTerms.has(key)) continue;
              seenAcrossTerms.add(key);
              termHits.push({ ...h, in: "text" });
            }
            // Also search third-party PDF annotations / sticky notes / form values (29.0/42.0).
            if (wants("note")) for (const a of doc.annotations ?? []) {
              if (allowedPages && !allowedPages.has(a.page)) continue;
              const hay = `${a.quoted ?? ""} ${a.contents ?? ""}`.trim();
              if (!hay || !matchesQueryTokens(hay, term)) continue;
              const snippet = `[${a.subtype}${a.author ? ` · ${a.author}` : ""}] ${hay}`.slice(0, 180);
              const key = `${a.page}:annot:${snippet}`;
              if (seenAcrossTerms.has(key)) continue;
              seenAcrossTerms.add(key);
              termHits.push({ page: a.page, snippet, in: "note" });
            }
            // And the reader's own marks and the record: token-scored for multi-word queries (42.0).
            const notes = [
              ...(wants("mark") ? getMarks(path).map((m) => ({ page: m.page, tag: "mark" as const, hay: [m.text, m.note].filter(Boolean).join(" — ") })) : []),
              ...(wants("record") ? activeFindings(path).map((f) => ({ page: f.pages[0]!, tag: "record" as const, hay: f.claim })) : []),
            ];
            for (const n of notes) {
              if (allowedPages && !allowedPages.has(n.page)) continue;
              if (!n.hay || !matchesQueryTokens(n.hay, term)) continue;
              const snippet = n.hay.slice(0, 180);
              const key = `${n.page}:${n.tag}:${snippet}`;
              if (seenAcrossTerms.has(key)) continue;
              seenAcrossTerms.add(key);
              termHits.push({ page: n.page, snippet, in: n.tag });
            }
            // Defined terms and tables after the passages themselves (42.x): they point at
            // a page, the passages are the evidence.
            if (wantsDefinitions && graph) {
              for (const d of graph.definitions) {
                if (allowedPages && !allowedPages.has(d.page)) continue;
                if (!matchesQueryTokens(`${d.term} ${d.snippet}`, term)) continue;
                const snippet = `[Defined: ${d.term}] ${d.snippet}`.slice(0, 180);
                const key = `${d.page}:def:${d.term.toLowerCase()}`;
                if (seenAcrossTerms.has(key)) continue;
                seenAcrossTerms.add(key);
                termHits.push({ page: d.page, snippet, in: "definition" });
              }
            }
            if (wantsTables && graph) {
              for (const t of graph.tables) {
                if (allowedPages && !allowedPages.has(t.page)) continue;
                const hay = [t.title, t.banner, ...t.columns].filter(Boolean).join(" | ");
                if (!matchesQueryTokens(hay, term)) continue;
                const snippet = `[Table] ${hay}`.slice(0, 180);
                const key = `${t.page}:tbl:${snippet}`;
                if (seenAcrossTerms.has(key)) continue;
                seenAcrossTerms.add(key);
                termHits.push({ page: t.page, snippet, in: "table" });
              }
            }
            perTerm.push(termHits);
          }
          const roundRobin: Hit[] = [];
          for (let k = 0; perTerm.some((hits) => k < hits.length); k += 1) {
            for (const hits of perTerm) if (k < hits.length) roundRobin.push(hits[k]!);
          }
          // Unless definitions were asked for by name, a few of them, not a page of them.
          const defCap = scope?.includes("definition") ? Infinity : definitionHitCap(maxResults);
          let defs = 0;
          const merged = roundRobin.filter((h) => h.in !== "definition" || (defs += 1) <= defCap);
          const truncated = merged.length > maxResults || merged.length < roundRobin.length;
          const sliced = truncated ? merged.slice(0, maxResults) : merged;
          const hits = doc.pageLabels
            ? sliced.map((h) => {
                const printedAs = R.printedLabel(doc, h.page);
                return printedAs ? { ...h, printedAs } : h;
              })
            : sliced;
          // Signal pages search CANNOT match: image/scan pages with little or no
          // extracted text aren't in the search index, so "no hits" there is not
          // evidence the term is absent. The model often searches before reading,
          // so surface this here (not just in outline).
          const unindexedPages = pages
            .filter((p) => p.text.trim().length < MIN_INDEX_CHARS)
            .map((p) => p.page);
          // Nothing found, in a language the document is not in (52.0).
          const found = perTerm.some((list) => list.length > 0);
          const languages = found ? [] : terms.map((term) => otherLanguage(term, allPages));
          const language = languages.length > 0 && languages.every(Boolean) ? languages[0]! : null;
          // And the document's own words for what it holds, to choose the next search from (57.0).
          const titles = !found && wants("text") ? sectionTitlesHint(sections) : null;
          const hint = [language ? otherLanguageHint(language) : null, titles].filter(Boolean).join("\n");
          const result = {
            hits,
            truncated,
            ...(hint ? { hint } : {}),
            ...(unindexedPages.length > 0
              ? {
                  unindexedPageCount: unindexedPages.length,
                  unindexedPages: R.compressPageRanges(unindexedPages),
                }
              : {}),
          };
          // Search output lands in context like any read — count it.
          chargeBudget(runGen, R.estimateTokens(JSON.stringify(result)));
          return result;
        },
      ),
  });
}
