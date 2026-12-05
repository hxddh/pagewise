import { tool } from "ai";
import { z } from "zod";
import { docCache } from "../../doc-cache";
import { waitForDocumentExtraction } from "../../load-document";
import { MIN_INDEX_CHARS } from "../../page-text-merge";
import { pagesWithFigures } from "../../read-figure";
import { pagesWithLinks } from "../../page-links";
import { getMarks, pagesWithMarks } from "../../mark-store";
import { describeLabels } from "../../page-labels";
import * as R from "../reading";
import type { ReadBudget } from "../reading";
import { getAgentRunAbortSignal } from "../../agent-abort";
import { loadSettings } from "../../settings";
import { providerOptionsFor, resolveModel } from "../../llm";
import { sectionMap } from "../../section-map-build";
import { sectionMapFor } from "../../section-map-store";
import { pageSpan, type MappedSection } from "../../../document/section-map";

/**
 * The `outline` tool: the document's structure and where things are. Local and
 * free, so never refused for budget (v33); facts only — no standing notes.
 */
export function createOutlineTool(
  budget: ReadBudget,
  chargeBudget: (runGen: number, chars: number) => void,
) {
  return tool({
      description:
        "Document overview: the bookmark/section tree (title → page) when there is " +
        "one, the total length, and which pages are densest, unreadable, or carry " +
        "figures, tables, links or the reader's marks. Jump to a section with it, " +
        "or plan reads of a large document.",
      inputSchema: z.object({
        previews: z
          .boolean()
          .optional()
          .describe(`A short text preview per page (first ${R.MAX_OUTLINE_PAGE_STATS} pages).`),
        pageStats: z
          .boolean()
          .optional()
          .describe("Every page's character count — large; the summary already has the totals."),
        sections: z
          .boolean()
          .optional()
          .describe(
            "A one- or two-sentence summary of every section, with its pages: for a question about the whole of a long document. Built once with a model call per section, then kept for this document.",
          ),
      }),
      contextSchema: R.docToolContextSchema,
      execute: R.bindToolExecute(
        () => budget.gen,
        async ({ previews = false, pageStats = false, sections = false }, options, runGen) => {
          const path = R.activeDocPath(options);
          // During fast-shell extraction the cache holds empty pages and no outline.
          await waitForDocumentExtraction(path);
          const doc = R.requireLoadedDoc(path);
          const pages = docCache.getPages(path);
          const allStats = pages.map((p) => {
            const printedAs = R.printedLabel(doc, p.page);
            return {
              page: p.page,
              ...(printedAs ? { printedAs } : {}),
              chars: p.text.length,
              ...(previews ? { preview: p.text.trim().slice(0, R.OUTLINE_PREVIEW_CHARS) } : {}),
            };
          });
          const totalChars = allStats.reduce((sum, p) => sum + p.chars, 0);
          const unindexedPages = pages
            .filter((p) => p.text.trim().length < MIN_INDEX_CHARS)
            .map((p) => p.page);
          const rawBookmarks = R.resolveOutline(doc);
          const bookmarks = doc.pageLabels
            ? rawBookmarks.map((b) => {
                const printedAs = R.printedLabel(doc, b.page);
                return printedAs ? { ...b, printedAs } : b;
              })
            : rawBookmarks;
          const pageLabelsNote = describeLabels(doc.pageLabels ?? null);
          // The section map (38.0): returned whenever one is kept — it is free
          // then — and built when asked for.
          let map: MappedSection[] | null = sectionMapFor(path, doc.identity, doc.stamp ?? "");
          let mapNote: string | undefined;
          if (sections && !map) {
            try {
              const got = await sectionMap(
                {
                  path,
                  identity: doc.identity,
                  stamp: doc.stamp,
                  totalPages: doc.totalPages || pages.length,
                  pages,
                  headings: rawBookmarks,
                },
                async () => {
                  const settings = await loadSettings();
                  return { model: resolveModel(settings), providerOptions: providerOptionsFor(settings) };
                },
                getAgentRunAbortSignal(),
              );
              map = got.sections;
              if (got.built) mapNote = `Built now, ${got.sections.length} model calls; kept for this document.`;
            } catch (e) {
              if (getAgentRunAbortSignal()?.aborted) throw e;
              mapNote = `The section map could not be built: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
            }
          }
          const figurePages = pagesWithFigures(doc.figures);
          const linkPages = pagesWithLinks(doc.links);
          const markPages = pagesWithMarks(path);
          const outlineMarks = R.outlineMarkList(path);
          // Previews live on the per-page entries, so asking for them implies
          // the list they sit on.
          const includeStats = pageStats || previews;
          const statsOmitted = includeStats
            ? Math.max(0, allStats.length - R.MAX_OUTLINE_PAGE_STATS)
            : 0;
          const result = {
            totalPages: doc.totalPages || pages.length,
            totalChars,
            densestPages: R.densest(allStats),
            ...(includeStats
              ? {
                  pages:
                    statsOmitted > 0 ? allStats.slice(0, R.MAX_OUTLINE_PAGE_STATS) : allStats,
                }
              : {}),
            // The tree is now in the transcript. Saying so here costs one line
            // in the messages; the alternative — withdrawing the tool for the
            // rest of the run — changes the tool block and throws away the
            // cached prefix on every remaining step.
            ...(statsOmitted > 0 ? { pageStatsOmitted: statsOmitted } : {}),
            ...(bookmarks.length > 0 ? { bookmarks } : {}),
            ...(map && map.length > 0
              ? {
                  sectionMap: map.map((m) => ({
                    ...(m.title ? { title: m.title } : {}),
                    pages: pageSpan(m),
                    ...(m.summary ? { summary: m.summary } : {}),
                  })),
                  sectionMapNote: `${mapNote ? `${mapNote} ` : ""}Summaries written by a model from each section's text, for finding your way: read the pages before stating or citing anything from them.`,
                }
              : {}),
            ...(!map?.length && mapNote ? { sectionMapNote: mapNote } : {}),
            ...(pageLabelsNote ? { pageLabelsNote } : {}),
            // Tables must be read whole — a reflowed table merges neighbouring
            // numbers into one wrong number.
            ...(doc.tablePages?.length ? { pagesWithTables: R.compressPageRanges(doc.tablePages) } : {}),
            // Notes somebody already wrote on this document. Carried in the
            // survey's OUTPUT, which costs nothing in the cached prefix — only
            // a tool's description and input schema sit there. Someone has
            // already said which sentence matters and why, and an answer given
            // without that is an answer given with less than the reader has.
            ...R.documentNotes(doc),
            // Without this, look could only be reached by guessing that
            // a page has a figure.
            ...(figurePages.length > 0
              ? {
                  pagesWithFigures: R.compressPageRanges(figurePages),
                }
              : {}),
            // Hyperlink destinations live only in the PDF's annotations, never
            // in the page text — reading a page is the only way to see them.
            ...(linkPages.length > 0
              ? {
                  pagesWithLinks: R.compressPageRanges(linkPages),
                }
              : {}),
            // What the reader marked says what they care about; it is nowhere in
            // the page text. Carried here in full rather than as page numbers
            // alone: "summarize what I marked" otherwise costs one page read
            // per marked page for text already held in memory.
            ...(markPages.length > 0
              ? {
                  pagesWithMarks: R.compressPageRanges(markPages),
                  ...(outlineMarks
                    ? { marks: outlineMarks }
                    : { markCount: getMarks(path).length }),
                }
              : {}),
            ...(unindexedPages.length > 0
              ? {
                  unindexedPageCount: unindexedPages.length,
                  unindexedPages: R.compressPageRanges(unindexedPages),
                }
              : {}),
          };
          // Outline output lands in context like any read — count it.
          chargeBudget(runGen, R.estimateTokens(JSON.stringify(result)));
          return result;
        },
      ),
  });
}
