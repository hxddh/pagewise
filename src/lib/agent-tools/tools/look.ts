import { tool } from "ai";
import { z } from "zod";
import { getRunOrActiveReaderSelection } from "../../active-selection";
import { describeImage, figuresOnPage, lookImage, viewRectToPdfRect } from "../../read-figure";
import { getAgentRunAbortSignal } from "../../agent-abort";
import { throwIfAborted } from "../../abort-utils";
import { waitForDocumentExtraction } from "../../load-document";
import { loadSettings, visionModelAvailable } from "../../settings";
import { isAgentMultimodalModel } from "../../model-capabilities";
import * as R from "../reading";
import type { ReadBudget } from "../reading";

/** What one attached image is charged to the run's read budget: about what a provider bills for it. */
export const LOOK_IMAGE_TOKENS = 1_600;

/**
 * Images `look` rendered for the main model, by tool call, until the next step
 * attaches them (agent.ts). Chat-completions APIs take images in user turns,
 * not in tool results, so the image rides in the turn after the call; it is
 * never stored in the transcript. Every image of a step waits for that step's
 * successor, however many there are — each is charged to the run's budget, which
 * bounds them — and a new run starts with none (Codex on #211).
 */
const pending = new Map<string, { page: number; bytes: Uint8Array; mediaType: string }>();

/** A run starts with no images waiting from an earlier one. */
export function clearLookImages(): void {
  pending.clear();
}

export function takeLookImage(toolCallId: string): { page: number; bytes: Uint8Array; mediaType: string } | null {
  const image = pending.get(toolCallId) ?? null;
  pending.delete(toolCallId);
  return image;
}

/**
 * The `look` tool (v33): see a page, a figure or the reader's boxed region.
 *
 * A model that can see gets the image itself — what a figure shows is the
 * model's to read, not a second model's paraphrase of it. One that cannot gets
 * the configured vision model's description, billed, against the run's scans.
 * What is looked at is exactly what was asked for: no figure index is swapped
 * for the full page, and the reader's region is used only when asked for.
 */
export function createLookTool(
  budget: ReadBudget,
  chargeBudget: (runGen: number, tokens: number) => void,
) {
  return tool({
    description:
      "See a page as an image: the whole page, one of its figures (1 = largest), or the region the reader boxed. " +
      "For charts, diagrams, scans and layout the text does not carry.",
    inputSchema: z.object({
      page: z.number().int().min(1),
      figure: z.number().int().min(1).optional().describe("Which figure on the page, largest first"),
      selection: z.boolean().optional().describe("The region the reader boxed on this page"),
      question: z.string().optional().describe("What to look for (used when a separate vision model looks)"),
    }),
    contextSchema: R.docToolContextSchema,
    execute: R.bindToolExecute(
      () => budget.gen,
      async ({ page, figure, selection, question }, options, runGen) => {
        const path = R.activeDocPath(options);
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);
        R.assertPageInBounds(doc, page);

        const figures = figuresOnPage(doc.figures, page);
        let rect;
        let target: "page" | "figure" | "selection" = "page";
        if (selection) {
          const sel = getRunOrActiveReaderSelection(path);
          if (sel?.kind !== "region" || sel.page !== page || !sel.pdfRect) {
            throw new Error(`The reader has no region boxed on page ${page}.`);
          }
          // Both kinds: an image's frame is its own pixels (pdf.ts getPageGeometry), and the box is
          // cut from it rather than sending the whole image (v34).
          rect = await viewRectToPdfRect(path, page, sel.pdfRect);
          target = "selection";
        } else if (figure !== undefined) {
          const f = figures[figure - 1];
          if (!f) throw new Error(`Page ${page} has ${figures.length} figure(s).`);
          rect = f.rect;
          target = "figure";
        }

        const signal = getAgentRunAbortSignal();
        throwIfAborted(signal);
        const settings = await loadSettings();
        const seesItself = isAgentMultimodalModel(settings.provider, settings.model);
        const base = {
          page,
          target,
          ...(target === "figure" ? { figure } : {}),
          figureCount: figures.length,
        };

        if (seesItself) {
          if (budget.used >= budget.max) return { ...base, attached: false, budget: R.budgetState(budget) };
          const image = await lookImage(path, doc, page, rect, signal);
          throwIfAborted(signal);
          const id = options.toolCallId;
          if (id) pending.set(id, { page, ...image });
          chargeBudget(runGen, LOOK_IMAGE_TOKENS);
          return { ...base, attached: true, budget: R.budgetState(budget) };
        }

        if (!(await visionModelAvailable())) return { ...base, visionAvailable: false };
        if (budget.gen !== runGen || budget.scans >= budget.maxScans) {
          return { ...base, budget: R.budgetState(budget) };
        }
        budget.scans += 1;
        const image = await lookImage(path, doc, page, rect, signal);
        const description = await describeImage(path, image, question, signal);
        throwIfAborted(signal);
        const result = { ...base, description, budget: R.budgetState(budget) };
        chargeBudget(runGen, R.estimateTokens(description));
        return result;
      },
    ),
  });
}

/**
 * The reader's boxed region as the image `look` would send (v34), for the
 * first step of a run on a model that sees: the question arrives with the
 * region already attached, instead of the model's first move being a `look`
 * call for the box the reader just drew. `viewRect` is the selection's own
 * top-left view rectangle (active-selection.ts).
 */
export async function selectionImage(
  path: string,
  page: number,
  viewRect: { x: number; y: number; width: number; height: number },
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; mediaType: string }> {
  const doc = R.requireLoadedDoc(path);
  R.assertPageInBounds(doc, page);
  return lookImage(path, doc, page, await viewRectToPdfRect(path, page, viewRect), signal);
}

/** Test seam. */
export function __resetLookImagesForTests(): void {
  pending.clear();
}
