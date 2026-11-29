/**
 * Local OCR in Rust (v31): PDFium renders, PP-OCRv6 reads (`ocr_native.rs`).
 *
 * Rust returns each detected line in bitmap pixels with PDFium's own
 * pixel→PDF transform; the lines are laid out here by `ocrPageFrom`, the same
 * code that ordered tesseract's words, so reading order and the runs a
 * citation is located among are what the spike measured
 * (docs/reviews/2026-11-29-native-ocr-spike.md: 98.9% against 87.5%).
 *
 * Unavailable outside Tauri or when the bundle's runtime does not load; the
 * service then reads with tesseract as before.
 */
import { invokeCmd } from "../invoke-cmd";
import { isTauriRuntime } from "../runtime";
import { docCache } from "../doc-cache";
import { ocrPageFrom, type OcrPage, type OcrPageIn, type OcrWordIn, type PixelToPdf } from "./ocr-result";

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
 * keeps holding it in Rust, so every later page would wait behind it. Scans
 * are read with tesseract from then on (Codex on #178).
 */
export function disableNativeOcr(): void {
  status = Promise.resolve(false);
}

/** Read one page (or a standalone image) with the native engine. */
export async function recognizeNative(path: string, page: number, dpi: number): Promise<OcrPage> {
  const expectedStamp = docCache.get(path)?.stamp;
  const out = await invokeCmd<NativePageOut>("ocr_native_page", {
    path,
    page,
    dpi,
    ...(expectedStamp ? { expectedStamp } : {}),
  });
  const [a, b, c, d, e, f] = out.toPdf;
  const toPdf: PixelToPdf = (x, y) => [a * x + b * y + e, c * x + d * y + f];
  return ocrPageFrom(nativeLayout(out.lines), toPdf);
}

/**
 * Line assembly: PP-OCR detects a widely spaced heading as one box per word.
 * Boxes on the same row whose gap is under one text height are one line.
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
      return sameRow && gap >= 0 && gap < Math.max(h, lh);
    });
    if (row) row.push(l);
    else out.push([l]);
  }
  return out;
}

/**
 * A line's words, boxes in proportion to character count and touching: the
 * engine has already split lines at column gutters, so no gap inside one may
 * read as one. Word runs are what the reading-order matcher follows (14.0).
 */
function wordsOf(line: NativeLine): OcrWordIn[] {
  const xs = line.quad.map((p) => p[0]);
  const ys = line.quad.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const text = line.text.trim();
  if (!text) return [];
  const tokens = [...text.matchAll(/\S+/g)];
  const perChar = (x1 - x0) / Math.max(1, [...text].length);
  const starts = tokens.map((m) => [...text.slice(0, m.index)].length);
  return tokens.map((m, i) => ({
    text: m[0],
    confidence: line.confidence * 100,
    bbox: { x0: x0 + starts[i]! * perChar, x1: i + 1 < tokens.length ? x0 + starts[i + 1]! * perChar : x1, y0, y1 },
  }));
}

/** The engine's lines in the shape `ocrPageFrom` reads. */
export function nativeLayout(lines: readonly NativeLine[]): OcrPageIn {
  return { blocks: [{ paragraphs: assembleLines(lines).map((row) => ({ lines: [{ words: row.flatMap(wordsOf) }] })) }] };
}

/** Test seam. */
export function __resetNativeOcrForTests(): void {
  status = null;
}
