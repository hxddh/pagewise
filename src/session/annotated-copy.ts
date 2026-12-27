/** The "PDF with evidence" export (`useWorkbench`), fetched when it is asked for. */
import type { ToastAction } from "../hooks/useToast";
import type { Locale } from "../i18n";
import { evidenceAnnotations, marksLeftOut, saveAnnotatedPdfWithPath, type AnnotationLabels } from "../lib/export-annotated";
import type { ExportOutcome } from "../lib/export-bridge";
import type { TranslateFn } from "../lib/llm-errors";
import type { LoadedDocument } from "../lib/types";
import { loadDocumentRuntime } from "./runtime";

/** Findings whose place is not known yet are waited for this long. */
const PLACES_WAIT_MS = 4000;

interface Session {
  t: TranslateFn;
  locale: Locale;
  showToast: (message: string, tone?: "error" | "success", action?: ToastAction) => void;
  revealAction: (savedPath: string) => ToastAction;
  /** Whether the document was opened with its password: the copy has none. */
  unlocked: () => boolean;
}

export async function exportAnnotatedCopy(doc: LoadedDocument, { t, locale, showToast, revealAction, unlocked }: Session): Promise<ExportOutcome> {
  const labels: AnnotationLabels = {
    assistant: "PageWise",
    reader: t("annotations.reader"),
    finding: t("annotations.finding"),
    mark: t("annotations.mark"),
    foundOnPage: (page) => t("annotations.foundOnPage", { page }),
    confirmed: t("annotations.confirmed"),
  };
  const snapshotStamp = doc.stamp ?? "";
  const rt = await loadDocumentRuntime();
  // Re-resolve any cleared or un-prewarmed finding anchors before filtering `WRITABLE` (41.0).
  await Promise.race([
    rt.prewarmPlacements(doc.path, rt.getFindings(doc.path)),
    new Promise((resolve) => setTimeout(resolve, PLACES_WAIT_MS)),
  ]);
  // What a colleague wrote on this copy is marks here before a new copy replaces it, or stays in that copy (52.0).
  if (!(await rt.evidenceSettled(doc.path))) await rt.restoreEvidence(doc.path);
  const keepEarlier = !(await rt.evidenceSettled(doc.path));
  const marks = rt.getMarks(doc.path);
  const annotations = await evidenceAnnotations(doc.path, snapshotStamp, rt.trustedFindings(doc.path), marks, labels);
  const left = marksLeftOut(marks, snapshotStamp);
  const leftOut = left > 0 ? t("toast.annotatedLeftOut", { count: left }) : "";
  if (annotations.length === 0) {
    showToast(leftOut || t("toast.annotatedNothing"), "error");
    return "nothing";
  }
  const name = doc.name.replace(/\.[^.]+$/, "") + "-annotated.pdf";
  const written = await saveAnnotatedPdfWithPath(doc.path, annotations, name, t("dialog.pdfFilter"), snapshotStamp, keepEarlier);
  if (written === null) return "cancelled";
  showToast(
    [t("toast.annotatedExported", { count: written.count }), leftOut, unlocked() ? t("toast.annotatedUnprotected") : ""]
      .filter(Boolean)
      .join(locale === "zh-CN" ? "" : " "),
    "success",
    revealAction(written.path),
  );
  return "saved";
}
