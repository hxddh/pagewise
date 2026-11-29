import { pageRuns } from "../../lib/finding-anchors";
import { nativeOcrAvailable, recognizeNativeRegion } from "../../lib/ocr/ocr-native";
import { regionToPdf, wordsInRegion } from "../../lib/ocr/ocr-region";
import { onEngine } from "../../lib/ocr/ocr-service";
import { extractRegion, type PageGeometry } from "../../lib/pdf";
import type { PdfRect, RegionText } from "../../lib/types";

/** Longest snapshot stored on a mark, matching the selection quote cap. */
const MAX_SNAPSHOT = 500;

/**
 * `[Image: Im2]`, `[Image: X4]` — the extractor's own marker for a picture it
 * found and could not read.
 */
const IMAGE_PLACEHOLDER = /\[Image:[^\]]*\]/g;

/**
 * The words a boxed region actually contains.
 *
 * Not the extractor's output as-is. Measured on a scanned page,
 * `extract_region` returns `"[Image: X4]"` rather than an empty string — store
 * that and the reader, who boxed a photograph, sees `[Image: X4]` in the
 * sidebar as though those were the words on the page. A region with nothing
 * readable in it gets an empty snapshot, which is honest: the rectangle is what
 * locates the mark, and the text was only ever there for the reader.
 *
 * A table is kept verbatim — it is the one thing worth quoting exactly, and
 * reflowing it would merge neighbouring numbers.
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
 * The words in a region boxed on a page (`pdfRect`: visible box, top-left
 * origin). A text layer's own words; on a scan, the region read on its own,
 * closer than the page was (v31 A9) — on the OCR service's one engine, ahead
 * of its sweep (v31.1) — else the page's recognised words inside it.
 */
export async function readRegion(path: string, page: number, pdfRect: PdfRect, geometry: PageGeometry): Promise<string> {
  let text = "";
  try {
    text = regionSnapshot(await extractRegion(path, page, pdfRect));
  } catch {
    // A region with no readable text is normal on a scan.
  }
  if (text.trim()) return text;
  const runs = await pageRuns(path, page);
  if (runs.source !== "ocr") return text;
  const region = regionToPdf(pdfRect, geometry.view);
  if (await nativeOcrAvailable()) text = await onEngine(path, () => recognizeNativeRegion(path, page, region)).catch(() => "");
  return text.trim() ? text : wordsInRegion(runs.items, pdfRect, geometry.view, geometry);
}
