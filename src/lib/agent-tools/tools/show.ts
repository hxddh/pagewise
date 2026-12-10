import { tool } from "ai";
import { z } from "zod";
import { checkCitation } from "../../citation-check";
import { previewReveal } from "../../preview-actions";
import * as R from "../reading";
import { waitForDocumentExtraction } from "../../load-document";

/**
 * The `show` tool (v33): the assistant turns the reader's view to a page, and
 * lights the words it means. Until v33 the view followed the assistant by
 * guesswork — a regex over the question decided whether a page it read was one
 * the reader wanted to see, and for most questions it did not move at all.
 * Now moving the view is something the assistant does, deliberately, when
 * showing is the answer ("where is…", "take me to…") or helps it.
 */
export function createShowTool() {
  return tool({
    description:
      "Turn the reader's view to a page, and highlight a passage on it when given its exact words. " +
      "Use when showing the place is part of the answer.",
    inputSchema: z.object({
      page: z.coerce.number().int().min(1),
      quote: z.string().min(1).optional().describe("Exact words on that page to highlight"),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      () => 0,
      async ({ page, quote }, options) => {
        const path = R.activeDocPath(options);
        // A document still in its fast first open has no text yet: the gate that checks the
        // evidence against the page would see an empty page (v34).
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);
        R.assertPageInBounds(doc, page);
        if (!quote) return { shown: previewReveal(page, null), page };
        const check = await checkCitation(path, doc.totalPages, { pages: [page], quote });
        const located = check.status === "located" && check.rects && check.rects.length > 0;
        const at = located ? (check.page ?? page) : page;
        const shown = previewReveal(at, located ? check.rects! : null, located ? check.secondPage : undefined);
        return { shown, page: at, highlighted: Boolean(located) };
      },
    ),
  });
}
