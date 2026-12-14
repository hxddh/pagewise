import { tool } from "ai";
import { z } from "zod";
import * as R from "../reading";
import { runExport, type ExportOutcome } from "../../export-bridge";
import type { ReadBudget } from "../reading";

const SAID: Record<ExportOutcome, string> = {
  saved: "Saved where the reader chose.",
  cancelled: "The reader closed the save dialog: nothing was written. Do not ask again unless they do.",
  nothing: "Nothing to write: the record has no findings and the document no marks.",
  unavailable: "This export is not available for this document.",
  failed: "The file could not be written.",
};

/**
 * The `export` tool (46.0): the assistant can hand the reader what the
 * record holds as a file, as the reader can from the Export dialog — the
 * report (findings and marks as Markdown) or a copy of the PDF with them
 * drawn in. It never writes by itself: the system save dialog opens and the
 * reader chooses where, or cancels (`export-bridge.ts`). One export a run,
 * so a run cannot put dialog after dialog in front of the reader.
 */
export function createExportTool(budget: ReadBudget) {
  let exportedInRun = -1;
  return tool({
    description:
      "The record as a file — report (Markdown) or annotated_pdf — through the reader's save dialog. Only when asked.",
    inputSchema: z.object({
      what: z.enum(["report", "annotated_pdf"]),
      includeText: z.boolean().optional(),
    }),
    contextSchema: R.docToolContextSchema,
    execute: async ({ what, includeText }) => {
      if (exportedInRun === budget.gen) {
        return { outcome: "refused", note: "One export a run: the reader already had a save dialog this run." };
      }
      exportedInRun = budget.gen;
      const outcome = await runExport(what, { includeText: includeText === true });
      return { outcome, note: SAID[outcome] };
    },
  });
}
