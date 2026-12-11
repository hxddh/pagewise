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
import { quickCallOptions } from "../../../model/policy";
import { languageModel } from "../../../model/registry";
import { ensureRole } from "../../../model/roles";
import { mapTodo, sectionMap } from "../../section-map-build";
import { sectionMapFor } from "../../section-map-store";
import { MAP_MIN_PAGES, pageSpan, type MappedSection } from "../../../document/section-map";

import { buildKnowledgeGraph } from "../../../document/knowledge-graph";
import { scopePages } from "./search";
import { yieldToUi } from "../../yield-to-ui";

/**
 * What `outline` yields while it builds a section map (up to `BUILD_BUDGET_MS`):
 * a preliminary tool output the reader's UI can show as progress. The final
 * output that follows is the outline itself, shaped exactly as before; nothing
 * reads a preliminary output as the result, and the model never sees one.
 */
export interface OutlineProgress {
  status: "building";
  /** Sections finished so far. */
  done: number;
  /** Sections this call is summarising. */
  total: number;
}

/**
 * The `outline` tool: the document's structure and where things are. Local and
 * free, so never refused for budget (v33/42.0); supports bookmark filtering and
 * returns zero-LLM defined-term, cross-reference override, and table catalogs.
 */
export function createOutlineTool(
  budget: ReadBudget,
  chargeBudget: (runGen: number, chars: number) => void,
) {
  return tool({
      description:
        "Document overview: the bookmark/section tree (title → page) when there is " +
        "one, the total length, table catalog, defined-term/override counts, and which pages " +
        "are densest, unreadable, or carry figures, tables, links or marks. " +
        "Use `filter`, `level`, or `pages` to drill into long bookmark trees.",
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
        filter: z
          .string()
          .min(1)
          .optional()
          .describe("Case-insensitive substring filter on bookmark titles (for >120 bookmarks)"),
        level: z.coerce
          .number()
          .int()
          .min(1)
          .max(6)
          .optional()
          .describe("Only include bookmarks up to this heading depth (e.g. 1 or 2)"),
        pages: z
          .union([z.number().int().min(1), z.string().min(1), z.array(z.coerce.number().int().min(1)).min(1)])
          .optional()
          .describe('Only include bookmarks inside this page range, e.g. "100-200"'),
      }),
      contextSchema: R.docToolContextSchema,
      // A generator: a section-map build takes up to a minute, and its progress is
      // yielded as preliminary outputs before the outline itself (OutlineProgress).
      execute: async function* (input, options) {
        // Capture the run generation at dispatch, as bindToolExecute does (reading.ts).
        const runGen = budget.gen;
        await yieldToUi();
        const queue: OutlineProgress[] = [];
        let wake: (() => void) | null = null;
        let settled = false;
        let result: Awaited<ReturnType<typeof build>> | undefined;
        let failure: { error: unknown } | null = null;
        void build(input, options ?? {}, runGen, (done, total) => {
          queue.push({ status: "building", done, total });
          wake?.();
        }).then(
          (r) => void (result = r),
          (error: unknown) => void (failure = { error }),
        ).finally(() => {
          settled = true;
          wake?.();
        });
        while (!settled) {
          if (queue.length > 0) {
            // Only the newest progress matters; earlier ones are already stale.
            const latest = queue[queue.length - 1]!;
            queue.length = 0;
            yield latest as never;
            continue;
          }
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
        }
        await yieldToUi();
        if (failure) throw (failure as { error: unknown }).error;
        yield result!;
      },
  });

  async function build(
    { previews = false, pageStats = false, sections = false, filter, level, pages: bookmarkPages }: {
      previews?: boolean;
      pageStats?: boolean;
      sections?: boolean;
      filter?: string;
      level?: number;
      pages?: number | string | number[];
    },
    options: { context?: { defaultDocPath: string | null }; toolCallId?: string; abortSignal?: AbortSignal },
    runGen: number,
    onProgress: (done: number, total: number) => void,
  ) {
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
    const totalPages = doc.totalPages || pages.length;
    const allowedBookmarkPages =
      bookmarkPages !== undefined ? scopePages(bookmarkPages, totalPages) : null;
    const filterFold = filter?.trim().toLowerCase();
    const filteredRaw = rawBookmarks.filter((b) => {
      if (level !== undefined && b.level > level) return false;
      if (allowedBookmarkPages && !allowedBookmarkPages.has(b.page)) return false;
      if (filterFold && !b.title.toLowerCase().includes(filterFold)) return false;
      return true;
    });
    const bookmarks = doc.pageLabels
      ? filteredRaw.map((b) => {
          const printedAs = R.printedLabel(doc, b.page);
          return printedAs ? { ...b, printedAs } : b;
        })
      : filteredRaw;
    const pageLabelsNote = describeLabels(doc.pageLabels ?? null);
    const graph = buildKnowledgeGraph(pages, rawBookmarks);
    // The section map (38.0): returned whenever one is kept — it is free
    // then — and built when asked for, for a document long enough to need
    // one (39.0: a 5-page paper with 30 subheadings cost 30 calls). A kept
    // map with sections still unsummarised — a failure, the time budget,
    // pages OCR has read since — is finished by the next ask.
    const mapSource = { path, identity: doc.identity, stamp: doc.stamp, totalPages, pages, headings: rawBookmarks };
    let map: MappedSection[] | null = sectionMapFor(path, doc.identity, doc.stamp ?? "");
    let mapNote: string | undefined;
    if (sections && !map && totalPages < MAP_MIN_PAGES) {
      mapNote = `No section map for a ${totalPages}-page document: read it instead.`;
    } else if (sections && (!map || mapTodo(mapSource, map).length > 0)) {
      const signals = [getAgentRunAbortSignal(), options.abortSignal].filter((x): x is AbortSignal => !!x);
      try {
        const got = await sectionMap(
          mapSource,
          async () => {
            // The quick role: a section's two sentences need the least thinking the model takes.
            const role = await ensureRole("quick");
            if (!role) throw new Error("No model is set for section summaries");
            const call = quickCallOptions(role);
            return {
              model: languageModel(role),
              providerOptions: call.providerOptions,
              reasoning: call.reasoning,
              maxOutputTokens: call.maxOutputTokens,
            };
          },
          signals.length > 0 ? AbortSignal.any(signals) : undefined,
          undefined,
          undefined,
          onProgress,
        );
        map = got.sections;
        const made = got.calls > 0 ? `Built now, ${got.calls} model calls; kept for this document.` : "";
        const left =
          got.missing > 0
            ? ` ${got.missing} of ${got.sections.length} sections are not summarised yet${got.error ? ` (${got.error})` : ""}: ask outline for sections again to finish them.`
            : "";
        mapNote = `${made}${left}`.trim() || undefined;
      } catch (e) {
        if (signals.some((x) => x.aborted)) throw e;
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
    const MAX_OUTLINE_BOOKMARKS = 120;
    const bookmarksOmitted = Math.max(0, bookmarks.length - MAX_OUTLINE_BOOKMARKS);
    const cappedBookmarks =
      bookmarksOmitted > 0 ? bookmarks.slice(0, MAX_OUTLINE_BOOKMARKS) : bookmarks;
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
      ...(cappedBookmarks.length > 0 ? { bookmarks: cappedBookmarks } : {}),
      ...(bookmarksOmitted > 0 ? { bookmarksOmitted } : {}),
      ...(graph.definitions.length > 0 ? { definedTermCount: graph.definitions.length } : {}),
      ...(graph.overrideCount > 0 ? { crossRefOverrideCount: graph.overrideCount } : {}),
      ...(graph.tables.length > 0
        ? {
            tableCatalog: graph.tables.slice(0, 15).map((t) => ({
              page: t.page,
              ...(t.title ? { title: t.title } : {}),
              ...(t.banner ? { banner: t.banner } : {}),
              columns: t.columns.slice(0, 6),
            })),
          }
        : {}),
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
  }
}
