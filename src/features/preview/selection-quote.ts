import { docCache } from "../../lib/doc-cache";
import { extractRegion, getPageGeometry, type PageGeometry } from "../../lib/pdf";
import type { PdfRect } from "../../lib/types";
import { cutQuote } from "../../lib/quote-cut";
import type { PageSelectionSlice } from "./useAskSelection";
import { structuredQuote } from "./region-quote";

export interface ClientRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Convert a selection rectangle in screen pixels into the page's own points.
 *
 * The text layer overlays the rendered page exactly, so its box is the page's
 * box and the ratio between them is the scale — whatever zoom or device pixel
 * ratio produced it. Beyond that, nothing about the screen's axes can be
 * assumed: a `/Rotate 90` page is painted turned, and the text layer with it,
 * so the corners go through the viewport's own transform rather than a
 * width-only ratio. Both corners are converted and then normalized, since
 * rotation can swap which one ends up on top.
 *
 * The result uses a top-left origin, matching what `extract_region` expects.
 */
export function clientRectToPageRect(
  selection: ClientRect,
  pageBox: ClientRect,
  geometry: PageGeometry,
): PdfRect {
  const scale = pageBox.width > 0 ? geometry.viewportWidth / pageBox.width : 1;
  const x1 = (selection.left - pageBox.left) * scale;
  const y1 = (selection.top - pageBox.top) * scale;
  const x2 = x1 + selection.width * scale;
  const y2 = y1 + selection.height * scale;

  const [ax, ay] = geometry.toPdfPoint(x1, y1);
  const [bx, by] = geometry.toPdfPoint(x2, y2);
  const [viewLeft, , , viewTop] = geometry.view;

  const left = Math.min(ax, bx);
  const right = Math.max(ax, bx);
  const bottom = Math.min(ay, by);
  const top = Math.max(ay, by);

  return {
    x: left - viewLeft,
    y: viewTop - top,
    width: right - left,
    height: top - bottom,
  };
}

/**
 * Prefer the structured text under a selection over the text layer's own.
 *
 * Selecting across a table through the DOM yields its cells run together —
 * `营业收入 1,2841,141` — which is exactly the ambiguity the extractor exists to
 * remove. Re-reading the selected region gives back the table as a table.
 *
 * Falls back to the DOM text on any failure, and on an image (nothing to re-read): this
 * path improves an interaction that already works, and must never be why it stops.
 */
function sliceEnvelope(rects: readonly ClientRect[]): ClientRect | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top);
    right = Math.max(right, r.left + r.width);
    bottom = Math.max(bottom, r.top + r.height);
  }
  const width = right - left;
  const height = bottom - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

/** What a selection reads as: the structured text under it, uncapped, or the text layer's own words. */
export interface SelectionText {
  text: string;
  /** A table or a formula was read under the selection (on any of its pages). */
  structured: "table" | "latex" | null;
}

async function resolveSelection(
  path: string,
  page: number,
  domText: string,
  selection: ClientRect,
  pageBox: ClientRect | null,
  pages?: PageSelectionSlice[],
): Promise<SelectionText> {
  const plain: SelectionText = { text: domText, structured: null };
  if (pages && pages.length > 1) {
    try {
      const parts = await Promise.all(
        pages.map(async (slice) => {
          const env = sliceEnvelope(slice.rects);
          if (!env || slice.pageBox.width <= 0) return null;
          const geometry = await getPageGeometry(path, slice.page);
          const rect = clientRectToPageRect(env, slice.pageBox, geometry);
          if (rect.width <= 0 || rect.height <= 0) return null;
          // A page's own selected words unless its region holds a table or a formula (v31.4): its
          // region text carries the envelope's extra words and the extractor's markup, and is empty on a scan.
          return structuredQuote(await extractRegion(path, slice.page, rect));
        }),
      );
      if (parts.some((p) => p !== null)) {
        const joined = parts
          .map((p, i) => p?.value ?? pages[i]!.text?.trim() ?? "")
          .filter(Boolean)
          .join("\n\n")
          .trim();
        const kind = parts.some((p) => p?.kind === "table") ? "table" : "latex";
        if (joined) return { text: joined, structured: kind };
      }
      return plain;
    } catch {
      return plain;
    }
  }

  if (!pageBox || pageBox.width <= 0 || docCache.get(path)?.kind === "image") return plain;
  try {
    const geometry = await getPageGeometry(path, page);
    const rect = clientRectToPageRect(selection, pageBox, geometry);
    if (rect.width <= 0 || rect.height <= 0) return plain;

    // A table or reconstructed LaTeX formula is worth quoting verbatim; plain
    // prose is not obviously better than what the user visibly selected.
    const structured = structuredQuote(await extractRegion(path, page, rect));
    return structured ? { text: structured.value, structured: structured.kind } : plain;
  } catch {
    return plain;
  }
}

/** The assistant's window, or undefined where there is none yet. */
const assistantWindow = () =>
  import("../../model/roles").then((m) => m.resolveRole("assistant")?.capabilities.contextTokens).catch(() => undefined);

/** The selection as a quote for the composer: as much as the model it goes to has room for, and saying so when cut. */
export async function selectionQuote(
  path: string,
  page: number,
  domText: string,
  selection: ClientRect,
  pageBox: ClientRect | null,
  pages?: PageSelectionSlice[],
): Promise<string> {
  const [{ text }, contextTokens] = await Promise.all([
    resolveSelection(path, page, domText, selection, pageBox, pages),
    assistantWindow(),
  ]);
  return cutQuote(text, contextTokens);
}

/**
 * The selection as the clipboard gets it (47.0): whole. A table copied through
 * Copy or Copy with citation used to stop at 500 characters, mid-row, with an
 * ellipsis — a table that no longer adds up. The cap is for the composer.
 */
export function selectionCopyText(
  path: string,
  page: number,
  domText: string,
  selection: ClientRect,
  pageBox: ClientRect | null,
  pages?: PageSelectionSlice[],
): Promise<SelectionText> {
  return resolveSelection(path, page, domText, selection, pageBox, pages);
}
