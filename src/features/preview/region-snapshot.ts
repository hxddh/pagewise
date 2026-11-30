import { docCache } from "../../lib/doc-cache";
import { figuresOnPage } from "../../lib/figures";
import { pageRuns } from "../../lib/finding-anchors";
import { figureRuns } from "../../lib/ocr/figure-text";
import { nativeOcrAvailable, recognizeNativeRegion } from "../../lib/ocr/ocr-native";
import { regionToPdf, wordsInRegion } from "../../lib/ocr/ocr-region";
import { ocrEnabled, onEngine } from "../../lib/ocr/ocr-service";
import { extractRegion, type PageGeometry } from "../../lib/pdf";
import type { PdfRect, RegionText } from "../../lib/types";

/** Longest snapshot stored on a mark, matching the selection quote cap. */
const MAX_SNAPSHOT = 500;

/** `[Image: Im2]`, `[Image: X4]`: the extractor's marker for a picture it found and could not read. */
const IMAGE_PLACEHOLDER = /\[Image:[^\]]*\]/g;

/**
 * The words a boxed region contains: not the extractor's `"[Image: X4]"` for a boxed photograph (an
 * empty snapshot is honest; the rectangle locates the mark). A table is kept verbatim: reflowing it
 * would merge neighbouring numbers.
 */
export function regionSnapshot(region: RegionText): string {
  const table = region.table?.trim();
  if (table) return truncate(table);
  const latex = region.latex?.trim();
  if (latex) return truncate(`$${latex}$`);
  const text = region.text.replace(IMAGE_PLACEHOLDER, " ").replace(/\s+/g, " ").trim();
  return truncate(text);
}

function truncate(text: string): string {
  return text.length > MAX_SNAPSHOT ? `${text.slice(0, MAX_SNAPSHOT)}…` : text;
}

/**
 * The words in a region boxed on a page: the text layer's; else on a scan the region read on its own
 * (v31 A9, queued on the one engine, v31.1), else the page's recognised words inside it. On a text
 * page, the words already read inside its figures, else the region read when it lies on a figure:
 * never a blank margin.
 */
export async function readRegion(path: string, page: number, pdfRect: PdfRect, geometry: PageGeometry): Promise<string> {
  // A region with no readable text is normal on a scan.
  const text = await extractRegion(path, page, pdfRect).then(regionSnapshot, () => "");
  const runs = text.trim() ? null : await pageRuns(path, page);
  if (!runs) return text;
  const region = regionToPdf(pdfRect, geometry.view);
  if (runs.source !== "ocr") {
    const known = wordsInRegion(figureRuns(path, page), pdfRect, geometry.view, geometry);
    const onFigure = figuresOnPage(docCache.get(path)?.figures, page).some(({ rect: f }) =>
      f.x < region.x + region.width && region.x < f.x + f.width && f.y < region.y + region.height && region.y < f.y + f.height,
    );
    if (known.trim() || !onFigure || !ocrEnabled()) return known; // local OCR off: no engine read (Codex on #190)
  }
  const read = (await nativeOcrAvailable()) ? await onEngine(path, () => recognizeNativeRegion(path, page, region)).catch(() => "") : "";
  return read.trim() ? read : runs.source === "ocr" ? wordsInRegion(runs.items, pdfRect, geometry.view, geometry) : "";
}
