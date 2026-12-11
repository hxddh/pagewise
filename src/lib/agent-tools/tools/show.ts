import { tool } from "ai";
import { z } from "zod";
import { checkCitation } from "../../citation-check";
import { previewOpenSidebar, previewReveal, previewZoom } from "../../preview-actions";
import { addMark, getMarks, marksLoaded, MAX_MARK_TEXT } from "../../mark-store";
import { docCache } from "../../doc-cache";
import * as R from "../reading";
import { waitForDocumentExtraction } from "../../load-document";
import { getPageGeometry } from "../../pdf";
import type { PdfRect } from "../../types";

/**
 * A located quote's rects are absolute PDF points, bottom-left origin; a mark's
 * are offsets from the page's visible box, top-left origin (`Mark.rects`).
 */
export function pdfRectToViewRect(view: readonly [number, number, number, number], r: PdfRect): PdfRect {
  const [left, , , top] = view;
  return { x: r.x - left, y: top - r.y - r.height, width: r.width, height: r.height };
}

async function toMarkRects(path: string, page: number, rects: readonly PdfRect[]): Promise<PdfRect[]> {
  const { view } = await getPageGeometry(path, page);
  return rects.map((r) => pdfRectToViewRect(view, r));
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
 */
export function createShowTool() {
  return tool({
    description:
      "Change the reader's view: a page, its exact words lit (mark keeps them marked, as yours), a zoom, or a sidebar " +
      "panel; when showing the place is part of the answer.",
    inputSchema: z.object({
      page: z.coerce.number().int().min(1).optional(),
      quote: z.string().min(1).optional().describe("Exact words on that page to highlight"),
      mark: z.boolean().optional(),
      zoom: z.enum(["fit-width", "fit-page", "in", "out"]).optional(),
      panel: z.enum(["outline", "pages"]).optional(),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      () => 0,
      async ({ page, quote, mark, zoom, panel }, options) => {
        const path = R.activeDocPath(options);
        if (page === undefined && !zoom && !panel) return { shown: false, reason: "pass page, zoom or panel" };
        if (page === undefined && (quote || mark)) return { shown: false, reason: "a quote or a mark needs its page" };
        const done: Record<string, unknown> = {};
        if (zoom) done.zoom = previewZoom(zoom) ? zoom : false;
        if (panel) done.panel = previewOpenSidebar(panel) ? panel : false;
        if (page === undefined) return { shown: true, ...done };
        // A document still in its fast first open has no text yet: the gate that checks the
        // evidence against the page would see an empty page (v34).
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);
        R.assertPageInBounds(doc, page);
        if (!quote) return { shown: previewReveal(page, null), page, ...done };
        const check = await checkCitation(path, doc.totalPages, { pages: [page], quote });
        const located = check.status === "located" && check.rects && check.rects.length > 0;
        const at = located ? (check.page ?? page) : page;
        const shown = previewReveal(at, located ? check.rects! : null, located ? check.secondPage : undefined);
        if (!mark) return { shown, page: at, highlighted: Boolean(located), ...done };
        // Only words found on the page are marked: a mark is a place, and a quote
        // that was not located has none.
        if (!located) return { shown, page: at, highlighted: false, marked: false, reason: "words not found on the page", ...done };
        const text = quote.trim();
        // Compared as stored: a mark keeps at most MAX_MARK_TEXT characters of its words.
        const stored = text.slice(0, MAX_MARK_TEXT);
        const stamp = doc.stamp ?? "";
        const second = check.secondPage;
        const rects = await toMarkRects(path, at, check.rects!);
        const secondRects = second ? await toMarkRects(path, second.page, second.rects) : null;
        // Checked after the awaits, right before writing: a document closed or changed meanwhile
        // has its marks out of memory, and a write would replace the reader's stored marks with this one.
        if (!marksLoaded(path) || docCache.get(path)?.stamp !== doc.stamp) {
          return { shown, page: at, highlighted: true, marked: false, reason: "the document was closed or changed", ...done };
        }
        const already = getMarks(path).some((m) => m.origin === "assistant" && m.page === at && m.text === stored);
        const added = already ? null : addMark(path, { page: at, rects, text, stamp, origin: "assistant" });
        if (added && second && secondRects) {
          addMark(path, { page: second.page, rects: secondRects, text, stamp, origin: "assistant" });
        }
        return { shown, page: at, highlighted: true, marked: already || Boolean(added), ...done };
      },
    ),
  });
}
