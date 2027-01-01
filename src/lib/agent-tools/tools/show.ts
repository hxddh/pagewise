import { tool } from "ai";
import { z } from "zod";
import { checkCitation } from "../../citation-check";
import { previewOpenSidebar, previewReveal, previewZoom } from "../../preview-actions";
import { addMarks, getMarks, marksLoaded, MAX_MARK_TEXT, removeAssistantMarks, type Mark, type NewMark } from "../../mark-store";
import { docCache } from "../../doc-cache";
import * as R from "../reading";
import { waitForDocumentExtraction } from "../../load-document";
import { getPageGeometry } from "../../pdf";
import { quotedParts } from "../../quote-rect";
import type { PdfRect, QuoteRect } from "../../types";

/**
 * A located quote's rects are absolute PDF points, bottom-left origin; a mark's
 * are offsets from the page's visible box, top-left origin (`Mark.rects`).
 */
export function pdfRectToViewRect(view: readonly [number, number, number, number], r: PdfRect): PdfRect {
  const [left, , , top] = view;
  return { x: r.x - left, y: top - r.y - r.height, width: r.width, height: r.height };
}

async function toMarkRects(path: string, page: number, rects: readonly QuoteRect[]): Promise<PdfRect[]> {
  const [geometry, parts] = await Promise.all([getPageGeometry(path, page), quotedParts(path, page, rects)]);
  return parts.map((r) => pdfRectToViewRect(geometry.view, r));
}

/**
 * The `show` tool (v33): the assistant turns the reader's view to a page, and
 * lights the words it means. Until v33 the view followed the assistant by
 * guesswork — a regex over the question decided whether a page it read was one
 * the reader wanted to see, and for most questions it did not move at all.
 * Now moving the view is something the assistant does, deliberately, when
 * showing is the answer ("where is…", "take me to…") or helps it.
 *
 * 45.0: the rest of what the reader does with the view — zoom to the width or
 * the whole page, open the outline or the pages — and leaving the words it
 * showed marked on the page. Its marks are the assistant's: drawn apart from
 * the reader's ink, and cleared together from the record panel.
 *
 * 52.0: `marks`, a list, each with its note. "Mark every deadline and say why" was a call for each, the view
 * jumping from one to the next, no reasons kept, and as many undos as marks.
 */
const MAX_MARKS_AT_ONCE = 40;

const plain = (words: string) => words.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** Its own marks only, in one undoable step (54.0): "take those highlights off" had no answer but the reader's own hand. */
function takeAway(path: string, wanted: ReadonlyArray<{ page: number; quote: string }>): Record<string, unknown> {
  if (!marksLoaded(path)) return { unmarked: 0, reason: "the document was closed or changed" };
  const textOf = (page: number) => plain(docCache.getPages(path).find((p) => p.page === page)?.text ?? "");
  // Words across a page break are two marks with the same text, the second on a page that does not have them whole.
  const names = (mark: Mark, w: { page: number; quote: string }) =>
    (mark.page === w.page || (mark.page === w.page + 1 && !textOf(mark.page).includes(plain(mark.text)))) &&
    (plain(mark.text).includes(plain(w.quote)) || plain(w.quote).includes(plain(mark.text)));
  const removed = removeAssistantMarks(path, wanted.length === 0 ? undefined : (mark) => wanted.some((w) => names(mark, w)));
  return { unmarked: removed.length, ...(removed.length === 0 ? { reason: "no such mark of yours" } : {}) };
}

/** The new marks' ids are for the answer's Undo (`marksMade`), not for the model. */
export function showToModelOutput({ output }: { output: unknown }) {
  const { markIds: _ids, ...said } = (output ?? {}) as Record<string, unknown>;
  return { type: "json" as const, value: (typeof output === "object" && output !== null ? said : (output ?? null)) as never };
}

export function createShowTool() {
  return tool({
    description:
      "Change the reader's view: a page, its words lit, a zoom, a sidebar panel; when showing the place is part " +
      "of the answer. `marks` leaves words marked, as yours, all in one call; `unmark` removes those, or all yours.",
    inputSchema: z.object({
      page: z.coerce.number().int().min(1).optional(),
      quote: z.string().min(1).optional().describe("Exact words on that page to highlight"),
      marks: z
        .array(z.object({ page: z.coerce.number().int().min(1), quote: z.string().min(1), note: z.string().optional() }))
        .max(MAX_MARKS_AT_ONCE)
        .optional(),
      unmark: z.boolean().optional(),
      zoom: z.enum(["fit-width", "fit-page", "in", "out"]).optional(),
      panel: z.enum(["outline", "pages"]).optional(),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      () => 0,
      async ({ page: said, quote, marks, unmark, zoom, panel }, options) => {
        const path = R.activeDocPath(options);
        const wanted = marks ?? [];
        let page = said;
        if (page === undefined && wanted.length === 0 && quote) return { shown: false, reason: "a quote needs its page" };
        if (unmark) return { shown: false, ...takeAway(path, wanted) };
        if (page === undefined && wanted.length === 0 && !zoom && !panel) {
          return { shown: false, reason: "pass page, marks, zoom or panel" };
        }
        const done: Record<string, unknown> = {};
        if (zoom) done.zoom = previewZoom(zoom) ? zoom : false;
        if (panel) done.panel = previewOpenSidebar(panel) ? panel : false;
        if (page === undefined && wanted.length === 0) return { shown: true, ...done };
        // A document still in its fast first open has no text yet: the gate that checks the
        // evidence against the page would see an empty page (v34).
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);
        // "Clause 10" taken for page 10 of three (59.0): the marks have their own pages, and a quote may have one that has it.
        if (page !== undefined && page > doc.totalPages && wanted.length > 0) page = undefined;
        const locate = async (p: number, words: string) => {
          const check = await checkCitation(path, doc.totalPages, { pages: [p], quote: words });
          return check.status === "located" && check.rects?.length ? { ...check, rects: check.rects, page: check.page ?? p } : null;
        };
        /** On the page named, or on the one page that has these very words (58.0): three right quotes with the next page's number left nothing marked. */
        const find = async (p: number, words: string) => {
          const there = p <= doc.totalPages ? await locate(p, words) : null;
          if (there) return there;
          const having = R.pageHolding(path, words);
          return having !== null && having !== p ? locate(having, words) : null;
        };
        // The view first, where one was asked for; else at the first place marked.
        const lit = page !== undefined && quote ? await find(page, quote) : null;
        if (page !== undefined && !lit) R.assertPageInBounds(doc, page);
        if (wanted.length === 0) {
          const at = lit?.page ?? page!;
          const shown = previewReveal(at, lit?.rects ?? null, lit?.secondPage);
          return { shown, page: at, ...(quote ? { highlighted: Boolean(lit) } : {}), ...done };
        }
        // Only words found on their page are marked: a mark is a place, and a quote not located has none.
        const notFound: Array<{ page: number; quote: string }> = [];
        /** Those marked on another page than was said. */
        const onPage: Array<{ page: number; quote: string }> = [];
        const adding: NewMark[] = [];
        let first: Awaited<ReturnType<typeof locate>> = null;
        let firstWords = "";
        /** Where each entry starts in `adding`: words across a page break are two marks and one entry. */
        const entryAt: number[] = [];
        let already = 0;
        const have = new Map(getMarks(path).filter((m) => m.origin === "assistant").map((m) => [`${m.page} ${m.text}`, m.id]));
        /** Marked before, and said something new of (54.0). */
        const notes = new Map<string, string>();
        for (const { page: p, quote: words, note } of wanted) {
          const at = await find(p, words);
          if (!at) {
            notFound.push({ page: p, quote: words.slice(0, 80) });
            continue;
          }
          if (at.page !== p) onPage.push({ page: at.page, quote: words.slice(0, 80) });
          if (!first) [first, firstWords] = [at, words];
          // Compared as stored: a mark keeps at most MAX_MARK_TEXT characters of its words.
          const text = words.trim().slice(0, MAX_MARK_TEXT);
          if (have.has(`${at.page} ${text}`)) {
            already += 1;
            const id = have.get(`${at.page} ${text}`)!;
            if (id && note?.trim()) notes.set(id, note.trim());
            continue;
          }
          have.set(`${at.page} ${text}`, "");
          const mark = { text, stamp: doc.stamp ?? "", origin: "assistant" as const };
          entryAt.push(adding.length);
          adding.push({ ...mark, page: at.page, rects: await toMarkRects(path, at.page, at.rects), ...(note?.trim() ? { note: note.trim() } : {}) });
          const second = at.secondPage;
          if (second) adding.push({ ...mark, page: second.page, rects: await toMarkRects(path, second.page, second.rects) });
        }
        const place = lit ?? (page === undefined ? first : null);
        const at = place?.page ?? page;
        const turn = () => {
          if (at === undefined) return;
          const text = place ? (lit ? quote! : firstWords).trim().slice(0, MAX_MARK_TEXT) : null;
          const mark = getMarks(path).find((m) => m.origin === "assistant" && m.page === at && m.text === text);
          Object.assign(done, { shown: previewReveal(at, place?.rects ?? null, place?.secondPage, mark?.id), page: at });
        };
        const missing = { ...(notFound.length > 0 ? { notFound } : {}), ...(onPage.length > 0 ? { foundOnOtherPage: onPage } : {}) };
        // Checked after the awaits, right before writing: a document closed or changed meanwhile
        // has its marks out of memory, and a write would replace the reader's stored marks with these.
        if (!marksLoaded(path) || docCache.get(path)?.stamp !== doc.stamp) {
          turn();
          return { shown: false, ...done, marked: 0, reason: "the document was closed or changed", ...missing };
        }
        const ids = addMarks(path, adding, notes).map((m) => m.id);
        const added = ids.length;
        turn();
        const full = added < adding.length ? { reason: "the document holds as many marks as it can" } : {};
        return { shown: false, ...done, marked: entryAt.filter((at) => at < added).length + already, ...missing, ...full, ...(added > 0 ? { markIds: ids } : {}) };
      },
    ),
    toModelOutput: showToModelOutput,
  });
}
