import { BRIEF_LABELS_EN, BRIEF_LABELS_ZH, pageRef } from "./export-brief";
import { getMarks } from "./mark-store";
import type { LoadedDocument } from "./types";

/**
 * The reader's marks, appended to the export.
 *
 * Export is the only way marks leave PageWise. They are deliberately NOT
 * written back into the PDF: that needs a PDF writer and, worse, rewrites the
 * reader's original file — corrupting a contract costs more than portability
 * between readers is worth.
 */
export interface ExportDocOptions {
  /** Whether `documentToMarkdown` includes the `## Marks` section (default true; pass false when marks were already emitted earlier in a combined report). */
  includeMarks?: boolean;
  locale?: "en" | "zh-CN";
}

/** `doc`: for the pages as printed, and to say which marks were not found in the version that is open. */
export function marksSection(path: string, locale: "en" | "zh-CN" = "en", doc: Pick<LoadedDocument, "pageLabels" | "stamp"> = {}): string[] {
  const marks = getMarks(path);
  if (marks.length === 0) return [];
  const zh = locale === "zh-CN";
  const labels = zh ? BRIEF_LABELS_ZH : BRIEF_LABELS_EN;
  const parts = [zh ? "## 批注" : "## Marks", ""];
  for (const mark of marks) {
    const pageLabel = `**${labels.page(pageRef(doc, mark.page, labels))}**`;
    const body = mark.text || (zh ? "（无文字）" : "(no text)");
    const about = [
      ...(mark.origin === "assistant" ? [zh ? "助手" : "Assistant"] : []),
      ...(doc.stamp && mark.stamp && mark.stamp !== doc.stamp
        ? [zh ? "留存于较早版本，当前版本里没有确切找到" : "kept from an earlier version, not surely found in this one"]
        : []),
    ];
    const said = about.length === 0 ? "" : zh ? ` _（${about.join("；")}）_` : ` _(${about.join("; ")})_`;
    parts.push(`- ${pageLabel} — ${body}${said}`);
    // Every line of a note stays inside its item: "# x" on a second paragraph was a heading (v31.4).
    if (mark.note) parts.push(`  - ${mark.note.trim().split(/\r?\n/).map((l, i) => (i && l ? `    ${l}` : l)).join("\n")}`);
  }
  parts.push("");
  return parts;
}

export function documentToMarkdown(doc: LoadedDocument, options?: ExportDocOptions): string {
  const zh = options?.locale === "zh-CN";
  const parts: string[] = [];
  const heading = doc.title?.trim() || doc.name;
  parts.push(`# ${heading}`, "");
  if (doc.title?.trim() && doc.title.trim() !== doc.name) {
    parts.push(`${zh ? "**来源：**" : "**Source:**"} ${doc.name}`, "");
  }

  if (options?.includeMarks !== false) {
    parts.push(...marksSection(doc.path, options?.locale, doc));
  }

  for (const page of [...doc.pages].sort((a, b) => a.page - b.page)) {
    const text = page.text.trim();
    if (!text) continue;
    parts.push(`<!-- page ${page.page} -->`, "", text, "");
  }

  return parts.join("\n").trimEnd() + "\n";
}

export function marksToMarkdown(doc: LoadedDocument, locale: "en" | "zh-CN" = "en"): string {
  const section = marksSection(doc.path, locale, doc);
  if (section.length === 0) return "";
  const heading = doc.title?.trim() || doc.name;
  const suffix = locale === "zh-CN" ? "批注" : "marks";
  return [`# ${heading} — ${suffix}`, "", ...section].join("\n").trimEnd() + "\n";
}
