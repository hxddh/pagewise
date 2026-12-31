import { loadSectionMap } from "./section-map-store";
import { docCache, mergeTablePages } from "./doc-cache";
import { clearCitationChecks } from "./citation-check-store";
import { clearFindingAnchors } from "./finding-anchor-cache";
import { invokeCmd } from "./invoke-cmd";
import { isTauriRuntime } from "./runtime";
import {
  disposeDocumentResources,
  documentKind,
  getInitialPageSize,
  getPdfAnnotations,
  getPdfOutline,
  getPdfPageLabels,
  openDocument,
  pinPdfSnapshot,
  preparePdfSwitch,
  type PdfBookmark,
} from "./pdf";
import { preflightDocument } from "./preflight-document";
import { classifyOpenError } from "./open-error";
import { preferAuthoredOutline, usableOutline } from "./outline-nav";
import { throwIfAborted } from "./abort-utils";
import { report, type LoadProgressCallback } from "./load-progress";
import type { DocumentModel, LoadedDocument } from "./types";
import { requireGrantedPath } from "./allowed-paths";
import { fileStamp } from "./file-stamp";
import { restoreEvidence, stageEvidence } from "./evidence-roundtrip";
import { fileIdentity } from "./file-identity";
import { loadIndexedPages } from "./index-store";
import { mergePageTextsOnReload } from "./page-text-merge";
import { scheduleIndex } from "../document/index-queue";
import { readViewerText } from "./viewer-text";
import { restoreOcr } from "./ocr/ocr-service";
import { clearStored } from "./clear-encrypted";
import { setMemoryOnly } from "./memory-only";

export interface LoadDocumentOptions {
  /** When true, build the document without touching docCache or the index queue. */
  deferCache?: boolean;
  /** True when reloading the currently open document in place (preserves session state on encrypted prompt). */
  isReload?: boolean;
  /** Initial target page so Page 1 / resume page dimensions are pre-seeded on Render 1 (29.0). */
  initialPage?: number | ((identity: string) => Promise<number>);
  /** Fired right after preflight resolves `(kind, stamp, identity)` so store reads can run in parallel (29.0). */
  onPreflight?: (meta: { kind: "pdf" | "image"; stamp: string; identity: string }) => void;
  /** Fired if pdf.js finishes Page 1 geometry before full Rust extraction completes on large PDFs (29.0). */
  onFastShell?: (doc: LoadedDocument) => void;
  /** Scan PDF annotations in the background after first paint instead of blocking open (29.0). */
  deferAnnotations?: boolean;
  /** Skip `scheduleIndex` inside `commitLoadedDocument` so caller can start it after paint (29.0). */
  deferScheduleIndex?: boolean;
}

const pendingExtractions = new Map<string, Promise<void>>();

/** Wait for an in-flight progressive extraction on `path`, if any, before agent tools read `docCache`. */
export async function waitForDocumentExtraction(path: string): Promise<void> {
  const pending = pendingExtractions.get(path);
  if (pending) await pending.catch(() => {});
}

/** Commit a staged document after chat hydration succeeds. */
export function commitLoadedDocument(
  doc: LoadedDocument,
  options?: { deferScheduleIndex?: boolean },
): LoadedDocument {
  const prevStamp = docCache.get(doc.path)?.stamp;
  docCache.set(doc);
  // Evidence scanned while it was staged, or with the document, can be restored now it is committed.
  void restoreEvidence(doc.path);
  // Checks and anchors resolved during a hot-reload against the old stamp die here (30.1).
  if (prevStamp !== undefined && prevStamp !== doc.stamp) {
    clearFindingAnchors(doc.path);
    clearCitationChecks(doc.path);
  }
  const current = docCache.get(doc.path) ?? doc;
  // Its text is not all there until pdf.js has read these pages: who waits for the one waits for the other (58.0).
  if (!current.extracting && current.viewerTextPages) {
    const { path } = current;
    const reading = readViewerText(path).finally(() => {
      if (pendingExtractions.get(path) === reading) pendingExtractions.delete(path);
    });
    pendingExtractions.set(path, reading);
  }
  if (!options?.deferScheduleIndex && !current.extracting) {
    scheduleIndex(current);
  }
  return current;
}

/** An open that failed at the text, not at the file: what `pdf.js` shows of it stands. */
function textAlone(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") return false;
  const kind = classifyOpenError(err)?.kind;
  return kind === undefined || kind === "timeout" || kind === "damaged";
}

export async function loadDocument(
  path: string,
  onProgress?: LoadProgressCallback,
  signal?: AbortSignal,
  options?: LoadDocumentOptions,
): Promise<LoadedDocument> {
  const name = path.split(/[/\\]/).pop() ?? path;

  // Run allowlist check and single-IPC preflight concurrently (29.0).
  const [, preflight] = await Promise.all([requireGrantedPath(path), preflightDocument(path)]);
  let kind: "pdf" | "image";
  let stamp: string;
  let identity: string;
  if (preflight) {
    kind = preflight.kind;
    stamp = preflight.stamp;
    identity = preflight.identity;
  } else {
    kind = await documentKind(path);
    [stamp, identity] = await Promise.all([fileStamp(path), fileIdentity(path)]);
  }
  // A PDF that Rust could not say it of is taken for encrypted, as Rust does: it decides what may be written to disk.
  // What is on the disk already goes only when Rust says so.
  const encrypted = preflight ? preflight.encrypted === true : kind === "pdf" && isTauriRuntime();
  setMemoryOnly(path, encrypted);
  options?.onPreflight?.({ kind, stamp, identity });
  if (preflight?.encrypted) await clearStored(path, identity).catch(() => {});

  report(onProgress, { stage: "opening", message: "load.openingFile", percent: 5 });
  throwIfAborted(signal);

  // Start reading cached vision & OCR pages immediately in parallel with PDF open (29.0).
  const storedPagesPromise = Promise.all([
    stamp ? loadIndexedPages(path, stamp, identity) : Promise.resolve([]),
    // An encrypted PDF's OCR stays in memory for the session (43).
    restoreOcr(path, identity, stamp, encrypted),
  ]);
  // A section map built in an earlier session (38.0): read into memory for the outline and the assistant.
  void loadSectionMap(path, identity, stamp);

  let doc: LoadedDocument;

  if (kind === "pdf") {
    preparePdfSwitch(path);
    pinPdfSnapshot(path, stamp);
    let resolveExtraction!: () => void;
    const extractionBarrier = new Promise<void>((r) => {
      resolveExtraction = r;
    });
    pendingExtractions.set(path, extractionBarrier);

    try {
      report(onProgress, { stage: "extracting", message: "load.extracting", percent: 20 });

      let extractionDone = false;
      let shell: LoadedDocument | null = null;
      const modelPromise: Promise<DocumentModel> = openDocument(path, signal)
        .finally(() => {
          extractionDone = true;
        })
        .catch((err: unknown) => {
          // Its page is on the screen already: reading on matters more than its text, which is then
          // recognised from the picture as a scan's is (57.0). Until then the page was taken away.
          if (!shell || signal?.aborted || !textAlone(err)) throw err;
          const pages = shell.pages.map(({ page }) => ({ page, text: "", needs_vision: true, has_table: false }));
          return { page_count: pages.length, title: null, pages, outline: [], structure_outline: [], links: [], figures: [] };
        });

      // Kick off pdf.js visual fast-track concurrently with Rust `openDocument`!
      const fastPdfPromise = (async () => {
        const at = options?.initialPage ?? 1;
        const targetPage = Math.max(1, typeof at === "number" ? at : await at(identity));
        const firstSize = await getInitialPageSize(path, targetPage);
        const page1Size =
          firstSize && firstSize.page !== 1 ? await getInitialPageSize(path, 1) : firstSize;
        const [rawOutline, rawLabels] = await Promise.all([
          getPdfOutline(path),
          firstSize ? getPdfPageLabels(path, firstSize.numPages) : Promise.resolve(null),
        ]);
        const seededSizes: Array<{ page: number; size: { width: number; height: number } }> = [];
        if (page1Size) seededSizes.push({ page: page1Size.page, size: page1Size.size });
        if (firstSize && firstSize.page !== 1) {
          seededSizes.push({ page: firstSize.page, size: firstSize.size });
        }

        if (
          options?.onFastShell &&
          !extractionDone &&
          !signal?.aborted &&
          firstSize &&
          firstSize.numPages > 0
        ) {
          const fastOutline = usableOutline(
            rawOutline.filter(
              (b): b is PdfBookmark & { page: number } => b.page !== null,
            ),
            firstSize.numPages,
          );
          shell = {
            path,
            name,
            kind: "pdf",
            pages: Array.from({ length: firstSize.numPages }, (_, i) => ({
              page: i + 1,
              text: "",
              source: "native" as const,
            })),
            totalPages: firstSize.numPages,
            stamp,
            ...(identity ? { identity } : {}),
            outline: fastOutline,
            pageLabels: rawLabels ?? undefined,
            initialPageSizes: seededSizes.length > 0 ? seededSizes : undefined,
            extracting: true,
          };
          options.onFastShell(shell);
        }
        return { firstSize, rawOutline, rawLabels, seededSizes };
      })();

      const [model, fastPdf] = await Promise.all([modelPromise, fastPdfPromise]);
      throwIfAborted(signal);

      report(onProgress, {
        stage: "extracting",
        message: "load.extractedPages",
        messageParams: { count: model.page_count },
        percent: 55,
      });

      const rawLabels =
        fastPdf.rawLabels ?? (await getPdfPageLabels(path, model.page_count));
      const scanned = options?.deferAnnotations
        ? []
        : await getPdfAnnotations(path, model.page_count, undefined, signal);
      const annotations = scanned.filter((a) => !a.pagewise);
      const evidence = scanned.complete ? scanned.filter((a) => a.pagewise) : [];
      throwIfAborted(signal);

      const viewerPages = model.pages.filter((p) => p.viewer_text).map((p) => p.page);
      doc = {
        path,
        name,
        kind: "pdf",
        pages: model.pages.map((p) => ({
          page: p.page,
          text: p.text,
          source: "native" as const,
          ...(p.hidden_text_chars ? { hiddenTextChars: p.hidden_text_chars } : {}),
        })),
        totalPages: model.page_count,
        stamp,
        ...(identity ? { identity } : {}),
        title: model.title ?? undefined,
        outline: preferAuthoredOutline(
          usableOutline(
            fastPdf.rawOutline.filter(
              (b): b is PdfBookmark & { page: number } => b.page !== null,
            ),
            model.page_count,
          ),
          usableOutline(model.structure_outline, model.page_count),
          usableOutline(model.outline, model.page_count),
        ),
        links: model.links,
        figures: model.figures,
        ...(viewerPages.length > 0 ? { viewerTextPages: viewerPages } : {}),
        tablePages: model.pages.filter((p) => p.has_table).map((p) => p.page),
        pageLabels: rawLabels ?? undefined,
        annotations,
        ...(evidence.length > 0 ? { evidence } : {}),
        ...(scanned.complete ? { evidenceComplete: true as const } : {}),
        ...(fastPdf.seededSizes.length > 0 ? { initialPageSizes: fastPdf.seededSizes } : {}),
      };

      if (options?.deferAnnotations) {
        void getPdfAnnotations(path, model.page_count, undefined, signal)
          .then((loadedNotes) => {
            if (signal?.aborted || !(loadedNotes.complete || loadedNotes.length > 0)) return;
            const current = docCache.get(path);
            const evidence = loadedNotes.complete ? loadedNotes.filter((a) => a.pagewise) : [];
            // Not committed yet (a switch still staging it): its evidence waits for the commit (Codex on #208).
            if (!current) return stageEvidence(path, stamp, evidence, loadedNotes.complete);
            if (current.stamp !== stamp) return;
            if (loadedNotes.length === 0) {
              docCache.set({ ...current, evidenceComplete: true });
              return;
            }
            docCache.set({
              ...current,
              annotations: loadedNotes.filter((a) => !a.pagewise),
              ...(evidence.length > 0 ? { evidence } : {}),
              ...(loadedNotes.complete ? { evidenceComplete: true as const } : {}),
            });
            void restoreEvidence(path);
            // Re-check citations now that external PDF markup (e.g. /StrikeOut) landed.
            clearFindingAnchors(path);
            clearCitationChecks(path);
          })
          .catch(() => {});
      }
    } catch (err) {
      if (!(options?.isReload && classifyOpenError(err)?.kind === "encrypted")) {
        disposeDocumentResources(path);
      }
      throw err;
    } finally {
      resolveExtraction();
      if (pendingExtractions.get(path) === extractionBarrier) {
        pendingExtractions.delete(path);
      }
    }
  } else {
    report(onProgress, { stage: "opening", message: "load.loadingImage", percent: 60 });
    if (isTauriRuntime() && stamp) {
      void invokeCmd("watch_document_cmd", { path, stamp }).catch(() => {});
    }
    doc = {
      path,
      name,
      kind: "image",
      pages: [{ page: 1, text: "" }],
      totalPages: 1,
      stamp,
      ...(identity ? { identity } : {}),
    };
  }

  const [cached, recognised] = await storedPagesPromise;
  if (cached.length > 0) {
    doc = { ...doc, pages: mergePageTextsOnReload(cached, doc.pages) };
  }
  if (recognised.length > 0) {
    doc = { ...doc, pages: mergePageTextsOnReload(recognised, doc.pages) };
  }
  const tablePages = mergeTablePages(doc.tablePages, doc.pages);
  if (tablePages !== undefined) {
    doc = { ...doc, tablePages };
  }
  throwIfAborted(signal);

  if (options?.deferCache) {
    report(onProgress, { stage: "done", message: "load.ready", percent: 100 });
    return doc;
  }

  return commitLoadedDocument(doc, { deferScheduleIndex: options?.deferScheduleIndex });
}
