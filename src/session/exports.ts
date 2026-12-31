/** The three exports (`useWorkbench`), fetched when one is asked for. */
import type { ToastAction } from "../hooks/useToast";
import type { Locale } from "../i18n";
import { checkAnswer, readCitation } from "../lib/citation-check";
import { docCache } from "../lib/doc-cache";
import { evidenceAnnotations, marksLeftOut, saveAnnotatedPdfWithPath, type AnnotationLabels } from "../lib/export-annotated";
import { briefToMarkdown, citationOptions, BRIEF_LABELS_EN, BRIEF_LABELS_ZH } from "../lib/export-brief";
import type { ExportOutcome } from "../lib/export-bridge";
import { documentToMarkdown, marksToMarkdown } from "../lib/export-document";
import { chatToMarkdown } from "../lib/export-markdown";
import type { TranslateFn } from "../lib/llm-errors";
import type { PageWiseUIMessage } from "../lib/message-metadata";
import { saveMarkdownFileWithPath } from "../lib/save-markdown";
import type { LoadedDocument } from "../lib/types";
import { loadDocumentRuntime } from "./runtime";

/** Findings whose place is not known yet, and citations not yet checked, are waited for this long. */
const WAIT_MS = 4000;

interface Session {
  t: TranslateFn;
  locale: Locale;
  showToast: (message: string, tone?: "error" | "success", action?: ToastAction) => void;
  revealAction: (savedPath: string) => ToastAction;
}

/** `unlocked`: whether the document was opened with its password. The copy has none. */
export async function exportAnnotatedCopy(doc: LoadedDocument, unlocked: () => boolean, { t, locale, showToast, revealAction }: Session): Promise<ExportOutcome> {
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
    new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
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

export async function exportConversation(doc: LoadedDocument, list: PageWiseUIMessage[], { t, locale, showToast, revealAction }: Session): Promise<void> {
  // Every citation checked before it is written down (v43.1): the file says which quotes were found.
  const answers = list
    .filter((m) => m.role === "assistant")
    .map((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n"));
  await Promise.race([
    Promise.all(answers.map((text) => checkAnswer(doc.path, doc.totalPages, text).catch(() => null))),
    new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
  ]);
  const md = chatToMarkdown(list, doc.name, locale, {
    pageLabels: doc.pageLabels ?? null,
    read: (markdown, c) => readCitation(doc.path, markdown, c),
  }, t);
  const name = doc.name.replace(/\.[^.]+$/, "") + "-chat.md";
  try {
    const savedPath = await saveMarkdownFileWithPath(md, name, t("dialog.markdownFilter"));
    if (savedPath) showToast(t("toast.chatExported"), "success", revealAction(savedPath));
  } catch {
    showToast(t("toast.exportFailed"), "error");
  }
}

/** `current`: the document open now. A switch to another, or a reload, while this waited ends the export. */
export async function exportRecord(
  doc: LoadedDocument,
  current: () => LoadedDocument | null,
  options: { includeText?: boolean },
  { t, locale, showToast, revealAction }: Session,
): Promise<ExportOutcome> {
  const rt = await loadDocumentRuntime();
  // Prewarm finding anchors BEFORE snapshotting `trustedFindings`: background
  // PDF annotation loading clears `placementCache`, and `checkCitation` does
  // not populate `placementCache` (41.0).
  await Promise.race([
    rt.prewarmPlacements(doc.path, rt.getFindings(doc.path)),
    new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
  ]);
  // The document text is read once extraction has finished (47.0); a switch to
  // another document, or a reload, while this waited ends the export.
  if (options.includeText) await rt.waitForDocumentExtraction(doc.path);
  const now = current();
  if (!now || now.path !== doc.path || (now.stamp ?? "") !== (doc.stamp ?? "")) return "unavailable";
  const entries = rt.trustedFindings(doc.path).filter((e) => e.trust !== "retracted");
  const parts: string[] = [];
  if (entries.length > 0) {
    // A kept answer's citations say what their checks found, as the conversation's export does (51.0).
    await Promise.race([
      Promise.all(entries.map((e) => e.finding.body && checkAnswer(doc.path, doc.totalPages, e.finding.body).catch(() => null))),
      new Promise((resolve) => setTimeout(resolve, WAIT_MS)),
    ]);
    const cite = citationOptions(locale, { pageLabels: doc.pageLabels ?? null, read: (markdown, c) => readCitation(doc.path, markdown, c) });
    parts.push(briefToMarkdown(doc, entries, locale === "zh-CN" ? BRIEF_LABELS_ZH : BRIEF_LABELS_EN, new Date(), cite).trimEnd());
  }
  const marks = marksToMarkdown(doc, locale);
  if (marks) parts.push(marks.trimEnd());
  if (parts.length === 0) {
    showToast(t("toast.noFindings"), "error");
    return "nothing";
  }
  if (options.includeText) {
    parts.push(documentToMarkdown(docCache.get(doc.path) ?? now, { includeMarks: false, locale }).trimEnd());
  }
  const md = `${parts.join("\n\n---\n\n")}\n`;
  const name = doc.name.replace(/\.[^.]+$/, "") + "-report.md";
  try {
    const savedPath = await saveMarkdownFileWithPath(md, name, t("dialog.markdownFilter"));
    if (!savedPath) return "cancelled";
    showToast(t("toast.reportExported"), "success", revealAction(savedPath));
    return "saved";
  } catch {
    showToast(t("toast.exportFailed"), "error");
    return "failed";
  }
}
