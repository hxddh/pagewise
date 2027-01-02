import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterFirstPaint } from "./after-first-paint";
import { isWebKitGtk } from "./webview";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import rendererUrl from "pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url";

/** Lazy-loaded pdf.js module (code-split from app entry). */
let pdfjsModule: typeof import("pdfjs-dist/legacy/build/pdf.mjs") | null = null;

export async function getPdfJs() {
  if (!pdfjsModule) {
    pdfjsModule = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjsModule.GlobalWorkerOptions.workerSrc = workerUrl;
    // pdf.js 6 draws pages in a second, renderer worker when this is set and the
    // webview has OffscreenCanvas (42.x): the main thread only receives each
    // finished frame as an ImageBitmap and copies it onto the page's canvas.
    // Without OffscreenCanvas (WebKitGTK before 2.40), or if the renderer fails
    // to start, pdf.js renders on the main thread exactly as before — see
    // `paintPage` in pdf.ts for the per-render fallback.
    //
    // Not on WebKitGTK (61.0): there every picture handed to that worker is lost, without an error, so
    // scans were blank and figures missing. Drawing on the main thread measured no slower.
    if (!isWebKitGtk()) pdfjsModule.GlobalWorkerOptions.rendererSrc = rendererUrl;
  }
  // An open needs the worker anyway, and only one that has answered is handed to pdf.js.
  const early = await earlyWorker;
  if (early && !sharedWorker) readyWorker = early;
  return pdfjsModule;
}

type PdfWorker = InstanceType<typeof import("pdfjs-dist/legacy/build/pdf.mjs").PDFWorker>;
let sharedWorker: PdfWorker | null = null;
let earlyWorker: Promise<Worker | null> | null = null;
let readyWorker: Worker | undefined;

/**
 * Starts pdf.js's worker without waiting for pdf.js (50.0): of all an open
 * needs it takes the longest, about 70 ms, and it runs beside the page.
 * Null when it cannot start, and pdf.js then starts its own, with its own
 * fallback to the main thread.
 */
function startWorkerEarly(): void {
  if (earlyWorker || typeof Worker !== "function") return;
  earlyWorker = new Promise((resolve) => {
    try {
      const worker = new Worker(workerUrl, { type: "module" });
      worker.addEventListener("message", () => resolve(worker), { once: true });
      worker.addEventListener("error", () => resolve(null), { once: true });
    } catch {
      resolve(null);
    }
  });
}

/**
 * One pdf.js worker for every document (45.0). Without it `getDocument`
 * starts a worker per document and tears it down with the document: compiling
 * and starting `pdf.worker` cost 40–55 ms of every open in the perf probe
 * (docs/reviews/2026-12-11-pagewise-v45-next-major-review.md §1, S6). A worker
 * passed in is not destroyed with the loading task, so it outlives documents;
 * pdf.js keeps each document's state apart by id. Undefined until pdf.js is in.
 */
export function getSharedPdfWorker(): PdfWorker | undefined {
  if (!pdfjsModule) return undefined;
  if (!sharedWorker || sharedWorker.destroyed) {
    sharedWorker = new pdfjsModule.PDFWorker(
      // pdf.js's types give `port` as null only.
      readyWorker && { port: readyWorker as unknown as null },
    );
    // Handed over once: a later one is pdf.js's own.
    readyWorker = undefined;
    earlyWorker = null;
  }
  return sharedWorker;
}

/**
 * Starts pdf.js's worker at once, as it runs beside the page, and fetches
 * pdf.js right after the first frame (44.0.1, 48.0, 50.0). pdf.js is kept off
 * the startup path so the welcome screen paints sooner. Warming both here means
 * the first document open does not wait for the 0.5 MB download or the worker's
 * start-up either. Failures are ignored: `getPdfJs` retries when a document is
 * actually opened.
 */
export function warmPdfJs(): void {
  startWorkerEarly();
  const run = () => {
    void getPdfJs()
      // Only warming: if the worker cannot start, pdf.js reports it to the loading task of
      // the document that uses it, where the open already handles errors.
      .then(() => getSharedPdfWorker()?.promise)
      .catch(() => {});
  };
  afterFirstPaint(run);
}

export type { PDFDocumentProxy };

/** Resolve bundled pdf.js support files against the live webview origin (Tauri-safe). */
export function pdfAssetUrl(relativePath: string): string {
  const base =
    typeof window !== "undefined" && window.location?.href
      ? window.location.href
      : import.meta.env.BASE_URL;
  return new URL(relativePath, base).href;
}

export function pdfCMapUrl(): string {
  return pdfAssetUrl("pdfjs/cmaps/");
}

export function pdfStandardFontUrl(): string {
  return pdfAssetUrl("pdfjs/standard_fonts/");
}

/** The JPEG 2000 / JBIG2 decoders and colour module (see copy-pdfjs-assets.mjs). */
export function pdfWasmUrl(): string {
  return pdfAssetUrl("pdfjs/wasm/");
}

/** Predefined ICC profiles, for colour-managed images. */
export function pdfIccUrl(): string {
  return pdfAssetUrl("pdfjs/iccs/");
}
