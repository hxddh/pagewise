import { tool } from "ai";
import type { ToolResultOutput } from "@ai-sdk/provider-utils";
import { lookImageLabel } from "../../compact-run-messages";
import { z } from "zod";
import { getRunOrActiveReaderSelection } from "../../active-selection";
import { describeImage, figuresOnPage, lookImage, viewRectToPdfRect } from "../../read-figure";
import { combineAbortSignals, getAgentRunAbortSignal } from "../../agent-abort";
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
 * Whether this run's `look` images ride inside the tool result itself (42.x).
 * The Responses API takes images in a function call's output (`input_image`),
 * so on OpenAI's own API the image goes where it belongs — with the call that
 * asked for it — and no extra user turn is needed. Chat Completions providers
 * take images only in user turns, so they keep the turn after the call
 * (`lookImagesFor` in agent.ts). Set by the agent as each run is prepared.
 */
let imagesInToolResults = false;

export function setLookImagesInToolResults(on: boolean): void {
  imagesInToolResults = on;
}

export function lookImagesRideInToolResults(): boolean {
  return imagesInToolResults;
}

/**
 * `toModelOutput` for `look`: on the Responses API, the result and the image
 * it attached, as content parts. The image is read, not taken — the SDK may
 * build the step's messages more than once — and `clearLookImages` drops it
 * when the run ends, so a later turn's history never carries it.
 */
export function lookToModelOutput({ toolCallId, output }: { toolCallId: string; output: unknown }): ToolResultOutput {
  const json: ToolResultOutput = { type: "json", value: (output ?? null) as never };
  if (!imagesInToolResults || !(output as { attached?: unknown } | null)?.attached) return json;
  const image = pending.get(toolCallId);
  if (!image) return json;
  return {
    type: "content",
    value: [
      { type: "text", text: JSON.stringify(output) },
      { type: "text", text: lookImageLabel(image.page) },
      { type: "file", data: { type: "data", data: image.bytes }, mediaType: image.mediaType },
    ],
  };
}

import { getPageGeometry, type PageGeometry } from "../../pdf";

/**
 * Convert a normalized `[x0, y0, x1, y1]` (0–1000 top-left viewport space)
 * crop box into PDF user-space bounds `{ x, y, width, height }` by mapping all
 * four viewport corners through `geom.toPdfPoint` (handles `/Rotate 90/180/270`
 * and non-zero CropBox origins).
 */
export function cropToPdfRect(
  geom: Pick<PageGeometry, "viewportWidth" | "viewportHeight" | "toPdfPoint">,
  crop: readonly [number, number, number, number],
): { x: number; y: number; width: number; height: number } {
  const [cx0, cy0, cx1, cy1] = crop;
  const x0 = Math.min(cx0, cx1) / 1000;
  const y0 = Math.min(cy0, cy1) / 1000;
  const x1 = Math.max(cx0, cx1) / 1000;
  const y1 = Math.max(cy0, cy1) / 1000;
  if (x1 - x0 < 0.02 || y1 - y0 < 0.02) {
    throw new Error("Crop box is too small; span at least 20 units on both axes.");
  }
  const vx0 = x0 * geom.viewportWidth;
  const vy0 = y0 * geom.viewportHeight;
  const vx1 = x1 * geom.viewportWidth;
  const vy1 = y1 * geom.viewportHeight;
  const corners = [
    geom.toPdfPoint(vx0, vy0),
    geom.toPdfPoint(vx1, vy0),
    geom.toPdfPoint(vx0, vy1),
    geom.toPdfPoint(vx1, vy1),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * The `look` tool (v33/42.0): see a page, a figure, a normalized crop zoom, or the reader's boxed region.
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
      "See a page as an image: the whole page, one of its figures (1 = largest), a normalized crop `[x0,y0,x1,y1]` (0–1000 top-left) to zoom into dense tables/charts, or the region the reader boxed.",
    inputSchema: z.object({
      page: z.coerce.number().int().min(1),
      figure: z.coerce.number().int().min(1).optional().describe("Which figure on the page, largest first"),
      selection: z.boolean().optional().describe("The region the reader boxed on this page"),
      crop: z
        .tuple([z.number().min(0).max(1000), z.number().min(0).max(1000), z.number().min(0).max(1000), z.number().min(0).max(1000)])
        .optional()
        .describe("Optional zoom box `[x0, y0, x1, y1]` in 0–1000 top-left page coordinates"),
      question: z.string().optional().describe("What to look for (used when a separate vision model looks)"),
    }),
    contextSchema: R.docToolContextSchema,
    toModelOutput: lookToModelOutput,
    execute: R.bindToolExecute(
      () => budget.gen,
      async ({ page, figure, selection, crop, question }, options, runGen) => {
        const path = R.activeDocPath(options);
        await waitForDocumentExtraction(path);
        const doc = R.requireLoadedDoc(path);
        R.assertPageInBounds(doc, page);

        const figures = figuresOnPage(doc.figures, page);
        let rect;
        let target: "page" | "figure" | "selection" | "crop" = "page";
        if (selection) {
          const sel = getRunOrActiveReaderSelection(path);
          if (sel?.kind !== "region" || sel.page !== page || !sel.pdfRect) {
            throw new Error(`The reader has no region boxed on page ${page}.`);
          }
          // Both kinds: an image's frame is its own pixels (pdf.ts getPageGeometry), and the box is
          // cut from it rather than sending the whole image (v34).
          rect = await viewRectToPdfRect(path, page, sel.pdfRect);
          target = "selection";
        } else if (crop) {
          const geom = await getPageGeometry(path, page);
          rect = cropToPdfRect(geom, crop);
          target = "crop";
        } else if (figure !== undefined) {
          const f = figures[figure - 1];
          if (!f) throw new Error(`Page ${page} has ${figures.length} figure(s).`);
          rect = f.rect;
          target = "figure";
        }

        const signal = combineAbortSignals(getAgentRunAbortSignal(), options.abortSignal);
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

