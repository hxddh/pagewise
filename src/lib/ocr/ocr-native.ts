/**
 * Local OCR in Rust (v31): PDFium renders, PP-OCRv6 reads (`ocr_native.rs`).
 *
 * Rust returns each detected line in bitmap pixels with PDFium's own
 * pixel→PDF transform; the lines are laid out here by `ocrPageFrom`, the same
 * code that ordered tesseract's words, so reading order and the runs a
 * citation is located among are what the spike measured
 * (docs/reviews/2026-11-29-native-ocr-spike.md: 98.9% against 87.5%).
 *
 * Unavailable outside Tauri or when the bundle's runtime does not load;
 * scans are then not read on this computer (vision can still read them).
 */
import { withDeadline } from "../abort-utils";
import { invokeCmd } from "../invoke-cmd";
import { isTauriRuntime } from "../runtime";
import { docCache } from "../doc-cache";
import type { PdfRect } from "../types";
import { CJK, ocrPageFrom, type OcrPage, type OcrPageIn, type OcrWordIn, type PixelToPdf } from "./ocr-result";

export interface NativeLine {
  text: string;
  /** 0–1. */
  confidence: number;
  quad: Array<[number, number]>;
}

interface NativePageOut {
  page: number;
  width: number;
  height: number;
  /** Pixel → PDF: x' = a·x + b·y + e, y' = c·x + d·y + f. */
  toPdf: [number, number, number, number, number, number];
  lines: NativeLine[];
  confidence: number;
  ms: number;
}

let status: Promise<boolean> | null = null;

/** Whether the native engine loaded. Asked once per session; the answer does not change. */
export function nativeOcrAvailable(): Promise<boolean> {
  status ??= !isTauriRuntime()
    ? Promise.resolve(false)
    : invokeCmd<{ available: boolean; error?: string }>("ocr_native_status")
        .then((s) => {
          if (!s.available && import.meta.env.DEV) console.warn("[ocr] native engine unavailable:", s.error);
          return s.available;
        })
        .catch(() => false);
  return status;
}

/**
 * Stop using the engine for this session: a recognition that never returns
 * keeps holding it in Rust, so every later page would wait behind it
 * (Codex on #178).
 */
export function disableNativeOcr(): void {
  status = Promise.resolve(false);
}

/** One page's local OCR: seconds normally, a minute on a slow machine at high resolution. */
export const OCR_PAGE_DEADLINE_MS = 120_000;

/** The engine's lines on one page, and its pixel → PDF mapping. */
async function readNative(
  path: string,
  page: number,
  dpi: number,
  region?: PdfRect,
): Promise<{ lines: NativeLine[]; toPdf: PixelToPdf }> {
  const expectedStamp = docCache.get(path)?.stamp;
  // One page that never finishes must not hold the queue behind it (38.0): it fails like an unreadable page.
  const out = await withDeadline(
    invokeCmd<NativePageOut>("ocr_native_page", {
      path,
      page,
      dpi,
      ...(expectedStamp ? { expectedStamp } : {}),
      ...(region ? { region: [region.x, region.y, region.width, region.height] } : {}),
    }),
    OCR_PAGE_DEADLINE_MS,
    "ocr-timeout",
  );
  const [a, b, c, d, e, f] = out.toPdf;
  return { lines: out.lines, toPdf: (x, y) => [a * x + b * y + e, c * x + d * y + f] };
}

/**
 * PP-OCR's page confidence on tesseract's scale, so one threshold
 * (`OCR_TRUSTED_CONFIDENCE`, 70) decides for both engines what was read
 * poorly: vision on "Auto" (v31 A8), unconfirmed citations (A7).
 *
 * PP-OCR is sure of itself: clean corpus pages score 97–99.8. Degraded on
 * purpose (blur, a 28% render, JPEG at quality 5), it still read most pages
 * word for word; where it misread one character in twelve, its mean fell to
 * 90–92. So 95 maps to 70, and the scale is stretched below.
 */
export function calibrated(confidence: number): number {
  return Math.max(0, Math.min(100, 70 + (confidence - 95) * 6));
}

/** Read one page (or a standalone image) with the native engine. */
export async function recognizeNative(path: string, page: number, dpi: number): Promise<OcrPage> {
  const { lines, toPdf } = await readNative(path, page, dpi);
  const read = ocrPageFrom(nativeLayout(lines), toPdf);
  return { ...read, confidence: calibrated(read.confidence) };
}

/**
 * Read a batch of PDF pages in one PDFium load and one parallel ONNX
 * recognition call (`ocr_native_pages`, 41.0).
 */
export async function recognizeNativeBatch(
  path: string,
  pages: readonly number[],
  dpi: number,
): Promise<Map<number, OcrPage>> {
  if (pages.length === 0) return new Map();
  const expectedStamp = docCache.get(path)?.stamp;
  const outs = await withDeadline(
    invokeCmd<NativePageOut[]>("ocr_native_pages", {
      path,
      pages: [...pages],
      dpi,
      ...(expectedStamp ? { expectedStamp } : {}),
    }),
    OCR_PAGE_DEADLINE_MS * Math.min(pages.length, 4),
    "ocr-timeout",
  );
  const result = new Map<number, OcrPage>();
  if (!Array.isArray(outs)) {
    for (const page of pages) result.set(page, await recognizeNative(path, page, dpi));
    return result;
  }
  for (const out of outs) {
    const [a, b, c, d, e, f] = out.toPdf;
    const toPdf: PixelToPdf = (x, y) => [a * x + b * y + e, c * x + d * y + f];
    const read = ocrPageFrom(nativeLayout(out.lines), toPdf);
    result.set(out.page, { ...read, confidence: calibrated(read.confidence) });
  }
  return result;
}

/**
 * Only the lines whose centre falls inside one of `rects` (PDF points): the text inside a page's figures (v31 A4).
 * A line whose words the page's text layer already has is dropped — a caption drawn over an image, say.
 */
export function linesInside(lines: readonly NativeLine[], toPdf: PixelToPdf, rects: readonly PdfRect[], pageText = ""): NativeLine[] {
  // Whole words only, any spacing: "API" is not in "capital", nor 5% in 25%. A number is whole
  // only past its decimal point, thousands comma and sign (v34): 5% is not in 2.5% or -5%, nor
  // 500 in 1,500 \u2014 the chart's own label would be dropped as "already on the page".
  const word = (c = "") => /[\p{L}\p{N}]/u.test(c) && !/[\u3400-\u9fff]/.test(c);
  const digit = (c = "") => /\p{N}/u.test(c);
  const known = (t: string) => {
    const cs = [...t.replace(/\s/g, "")];
    const body = cs.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*");
    const before = digit(cs[0]) ? "(?<![\\p{L}\\p{N}])(?<!\\p{N}[.,])(?<![-\u2212])" : word(cs[0]) ? "(?<![\\p{L}\\p{N}])" : "";
    const after = digit(cs[cs.length - 1]) ? "(?![\\p{L}\\p{N}])(?![.,]\\p{N})" : word(cs[cs.length - 1]) ? "(?![\\p{L}\\p{N}])" : "";
    return !!cs.length && new RegExp(`${before}${body}${after}`, "iu").test(pageText);
  };
  return lines.filter((l) => {
    const cx = l.quad.reduce((n, p) => n + p[0], 0) / l.quad.length;
    const cy = l.quad.reduce((n, p) => n + p[1], 0) / l.quad.length;
    const [x, y] = toPdf(cx, cy);
    const inside = rects.some((r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height);
    return inside && !known(l.text);
  });
}

/** The text inside `rects` on a page with a text layer (v31 A4). */
export async function recognizeNativeIn(path: string, page: number, rects: readonly PdfRect[], pageText: string, dpi: number): Promise<OcrPage> {
  const { lines, toPdf } = await readNative(path, page, dpi);
  const read = ocrPageFrom(nativeLayout(linesInside(lines, toPdf, rects, pageText)), toPdf);
  return { ...read, confidence: calibrated(read.confidence) };
}

/** Regions are small: read them at the engine's highest resolution. */
const REGION_DPI = 400;

/**
 * The text inside `region` (absolute PDF points, bottom-left origin) on a
 * scan, read on its own at a higher resolution than the page (v31 A9).
 */
export async function recognizeNativeRegion(path: string, page: number, region: PdfRect): Promise<string> {
  const { lines, toPdf } = await readNative(path, page, REGION_DPI, region);
  return ocrPageFrom(nativeLayout(lines), toPdf).text;
}

/**
 * Line assembly: PP-OCR detects a widely spaced heading as one box per word.
 * Boxes on the same row under 0.6 of a text height apart are one line — not a
 * whole height (v31.1): narrow table columns sit 0.67–0.98 apart in the corpus.
 */
function assembleLines(lines: readonly NativeLine[]): NativeLine[][] {
  const box = (l: NativeLine) => {
    const xs = l.quad.map((p) => p[0]);
    const ys = l.quad.map((p) => p[1]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  const out: NativeLine[][] = [];
  for (const l of lines) {
    const b = box(l);
    const h = b.y1 - b.y0;
    const row = out.find((r) => {
      const last = box(r[r.length - 1]!);
      const lh = last.y1 - last.y0;
      const sameRow = Math.abs((last.y0 + last.y1) / 2 - (b.y0 + b.y1) / 2) < Math.min(h, lh) * 0.5;
      const gap = b.x0 - last.x1;
      return sameRow && gap >= 0 && gap < Math.max(h, lh) * 0.6;
    });
    if (row) row.push(l);
    else out.push([l]);
  }
  return out;
}

/** A Latin word, or one CJK character: Chinese is set without spaces. */
const WORD = new RegExp(`${CJK.source}|(?:(?!${CJK.source})\\S)+`, "g");

/**
 * A line's words, boxes in proportion to character count and touching: the
 * engine has already split lines at column gutters, so no gap inside one may
 * read as one. Word runs are what the reading-order matcher follows (14.0),
 * and what a located quote lights: one per CJK character (v31.1).
 */
function wordsOf(line: NativeLine): OcrWordIn[] {
  const xs = line.quad.map((p) => p[0]);
  const ys = line.quad.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const text = line.text.trim();
  if (!text) return [];
  const tokens = [...text.matchAll(WORD)];
  const perChar = (x1 - x0) / Math.max(1, [...text].length);
  const starts = tokens.map((m) => [...text.slice(0, m.index)].length);
  return tokens.map((m, i) => {
    // No space before it in the engine's line ("使用API接口"): the text keeps it that way.
    const prev = tokens[i - 1];
    const glued = prev !== undefined && prev.index! + prev[0].length === m.index;
    return {
      text: m[0],
      confidence: line.confidence * 100,
      bbox: { x0: x0 + starts[i]! * perChar, x1: i + 1 < tokens.length ? x0 + starts[i + 1]! * perChar : x1, y0, y1 },
      ...(glued ? { glued } : {}),
    };
  });
}

/** The engine's lines in the shape `ocrPageFrom` reads. */
export function nativeLayout(lines: readonly NativeLine[]): OcrPageIn {
  return { blocks: [{ paragraphs: assembleLines(lines).map((row) => ({ lines: [{ words: row.flatMap(wordsOf) }] })) }] };
}

/** Test seam. */
export function __resetNativeOcrForTests(): void {
  status = null;
}
