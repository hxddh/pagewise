import { tool } from "ai";
import { z } from "zod";
import { docCache } from "../../doc-cache";
import { waitForDocumentExtraction } from "../../load-document";
import { MIN_INDEX_CHARS } from "../../page-text-merge";
import { searchForAgent, type AgentSearchHit } from "../../../document/search";
import { formatSearchPreview } from "../../search-preview";
import { emitAgentProgress } from "../../agent-progress";
import { getMarks } from "../../mark-store";
import { activeFindings } from "../../finding-store";
import * as R from "../reading";
import type { ReadBudget } from "../reading";

/** The `search` tool. Everything shared with the other five lives in ../reading. */
type Source = "text" | "note" | "mark" | "record";

/**
 * The `search` tool (v33). Local and free, so never refused for budget; each hit
 * says where it came from — the page's text, a note written on the PDF, the
 * reader's mark, or the record — as a field, and `in` narrows to some of them.
 */
export function createSearchTool(
  budget: ReadBudget,
  chargeBudget: (runGen: number, chars: number) => void,
) {
  return tool({
      description:
        "Find words in the document: its text, notes written on the PDF, the reader's marks and the record. " +
        "Pass `query` or up to 5 `queries`; `truncated` means more hits exist.",
      inputSchema: z.object({
        query: z.string().min(1).optional(),
        queries: z
          .array(z.string().min(1))
          .min(1)
          .max(5)
          .optional()
          .describe("Up to 5 synonyms or terms to search in one call"),
        in: z
          .array(z.enum(["text", "note", "mark", "record"]))
          .min(1)
          .optional()
          .describe("Where to look (default everywhere)"),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe(`Max hits to return (default ${R.DEFAULT_SEARCH_HITS})`),
      }),
      contextSchema: R.docToolContextSchema,
      execute: R.bindToolExecute(
        () => ({ message: "Searching document…", key: "agent.activitySearch" }),
        "search",
        () => budget.gen,
        async ({ query, queries, in: scope, maxResults = R.DEFAULT_SEARCH_HITS }, options, runGen) => {
          const path = R.activeDocPath(options);
          await waitForDocumentExtraction(path);
          const doc = R.requireLoadedDoc(path);
          const wants = (s: Source) => !scope || scope.includes(s);
          const terms = [
            ...(query ? [query] : []),
            ...(queries ?? []),
          ]
            .map((q) => q.trim().slice(0, 400))
            .filter(Boolean)
            .slice(0, 5);
          if (terms.length === 0) {
            return { hits: [], truncated: false };
          }
          const pages = docCache.getPages(path);
          const seenAcrossTerms = new Set<string>();
          // Each term's hits, then taken in turn: a second term is not crowded out by the first (v31.3).
          type Hit = AgentSearchHit & { in: Source };
          const perTerm: Hit[][] = [];
          for (const term of terms) {
            const termHits: Hit[] = [];
            if (wants("text")) for (const h of searchForAgent(pages, term, maxResults + 1)) {
              const key = `${h.page}:${h.snippet}`;
              if (terms.length > 1 && seenAcrossTerms.has(key)) continue;
              seenAcrossTerms.add(key);
              termHits.push({ ...h, in: "text" });
            }
            // Also search third-party PDF annotations / sticky notes / form values (29.0).
            const lower = term.toLowerCase();
            if (wants("note")) for (const a of doc.annotations ?? []) {
              const hay = `${a.quoted ?? ""} ${a.contents ?? ""}`.trim();
              if (!hay || !hay.toLowerCase().includes(lower)) continue;
              const snippet = `[${a.subtype}${a.author ? ` · ${a.author}` : ""}] ${hay}`.slice(0, 180);
              const key = `${a.page}:annot:${snippet}`;
              if (seenAcrossTerms.has(key)) continue;
              seenAcrossTerms.add(key);
              termHits.push({ page: a.page, snippet, in: "note" });
            }
            // And the reader's own marks and the record: what they and the assistant noted is searchable too (v32).
            const notes = [
              ...(wants("mark") ? getMarks(path).map((m) => ({ page: m.page, tag: "mark" as const, hay: [m.text, m.note].filter(Boolean).join(" — ") })) : []),
              ...(wants("record") ? activeFindings(path).map((f) => ({ page: f.pages[0]!, tag: "record" as const, hay: f.claim })) : []),
            ];
            for (const n of notes) {
              if (!n.hay || !n.hay.toLowerCase().includes(lower)) continue;
              const snippet = n.hay.slice(0, 180);
              const key = `${n.page}:${n.tag}:${snippet}`;
              if (seenAcrossTerms.has(key)) continue;
              seenAcrossTerms.add(key);
              termHits.push({ page: n.page, snippet, in: n.tag });
            }
            perTerm.push(termHits);
          }
          const merged: Hit[] = [];
          for (let k = 0; perTerm.some((hits) => k < hits.length); k += 1) {
            for (const hits of perTerm) if (k < hits.length) merged.push(hits[k]!);
          }
          const truncated = merged.length > maxResults;
          const sliced = truncated ? merged.slice(0, maxResults) : merged;
          const hits = doc.pageLabels
            ? sliced.map((h) => {
                const printedAs = R.printedLabel(doc, h.page);
                return printedAs ? { ...h, printedAs } : h;
              })
            : sliced;
          const preview = formatSearchPreview(hits);
          if (preview) {
            emitAgentProgress(preview.message, "search", {
              key: "agent.activitySearchMatches",
              params: { count: preview.pages, preview: preview.snippets },
            });
          }
          // Signal pages search CANNOT match: image/scan pages with little or no
          // extracted text aren't in the search index, so "no hits" there is not
          // evidence the term is absent. The model often searches before reading,
          // so surface this here (not just in outline).
          const unindexedPages = pages
            .filter((p) => p.text.trim().length < MIN_INDEX_CHARS)
            .map((p) => p.page);
          const result = {
            hits,
            truncated,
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
