/**
 * The record, as something to take away.
 *
 * Four things could leave PageWise before 12.0: the chat, a summary of its
 * last answer, the document's text, and the reader's marks. The record — the
 * one thing the app builds up across questions — could not. The 11.0 review
 * put it plainly: the reader's work stayed in a filtered list, and turning it
 * into a briefing meant reopening the chat and copying by hand.
 *
 * A brief is the record filed by trust. What the reader vouched for and what
 * the page confirmed are conclusions; the wording each rests on is evidence;
 * what the file changed under, what the page did not carry, and what had
 * nothing to check against are listed to re-check, with the reason. Retracted
 * entries are not in it: a brief is what stands, not the history of what did.
 *
 * Every page reference is the printed number when the document has one, with
 * the sheet count behind it — the same rule the toolbar follows — so a page
 * named here is a page the reader can turn to in any viewer.
 */
import { dollarFormulas } from "./formula-text";
import { citationsToText, type Citation, type CitationTextOptions } from "./citations";
import type { CitationCheck } from "./citation-check-store";
import type { Finding } from "./finding-store";
import { labelForPage } from "./page-labels";
import { TRUST_KNOWN, type Trust } from "./finding-trust";
import { briefReasons, citationExportReason } from "./trust-text";
import type { LoadedDocument } from "./types";

export interface BriefEntry {
  finding: Finding;
  trust: Trust;
}

/**
 * The headings and phrases, so the file reads in the reader's language. The
 * reason lines come from `trust-text.ts` — the same table the chip, the
 * record and the CSV read — so the brief cannot say a state the app does not.
 */
export interface BriefLabels {
  title: string;
  document: string;
  exported: string;
  pages: string;
  conclusions: string;
  evidence: string;
  toRecheck: string;
  nothingHere: string;
  page: (ref: string) => string;
  /** The physical page beside a printed label that differs: "(sheet 12)". */
  sheet: (page: number) => string;
  trust: Record<Exclude<Trust, "retracted">, string>;
  keptFromAnswer: string;
}

export const BRIEF_LABELS_EN: BriefLabels = {
  title: "Brief",
  document: "Document",
  exported: "Exported",
  pages: "pages",
  conclusions: "Conclusions",
  evidence: "Evidence",
  toRecheck: "To re-check",
  nothingHere: "Nothing yet.",
  page: (ref) => `p. ${ref}`,
  sheet: (page) => ` (sheet ${page})`,
  trust: briefReasons("en"),
  keptFromAnswer: "Kept from an answer",
};

export const BRIEF_LABELS_ZH: BriefLabels = {
  title: "阅读简报",
  document: "文档",
  exported: "导出时间",
  pages: "页",
  conclusions: "结论",
  evidence: "依据",
  toRecheck: "待复核",
  nothingHere: "暂无。",
  page: (ref) => `第 ${ref} 页`,
  sheet: (page) => `（第 ${page} 张）`,
  trust: briefReasons("zh-CN"),
  keptFromAnswer: "留自一条回答",
};

/** "47" for an ordinary page; "xii (sheet 12)" when the printed number differs. */
export function pageRef(
  doc: Pick<LoadedDocument, "pageLabels">,
  page: number,
  labels: Pick<BriefLabels, "sheet"> = BRIEF_LABELS_EN,
): string {
  const label = labelForPage(doc.pageLabels ?? null, page);
  return label ? `${label}${labels.sheet(page)}` : String(page);
}

function pagesRef(doc: Pick<LoadedDocument, "pageLabels">, pages: readonly number[], labels: BriefLabels): string {
  return pages.map((p) => pageRef(doc, p, labels)).join(", ");
}

/** A quote as a Markdown blockquote, one line per source line. */
function quote(text: string): string[] {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `> ${line}`);
}

/**
 * What the export knows about the document an answer cites (v43.1): its
 * printed page labels, so a citation names the page the Brief names, and each
 * citation's check as the chips read it, so a quote that was not found leaves
 * the app saying so.
 */
export interface ChatCitationContext {
  pageLabels?: readonly string[] | null;
  /** The check of one citation, read against the answer it sits in; null while unknown. */
  read?: (markdown: string, c: Citation) => Pick<CitationCheck, "status"> | null;
}

export function citationOptions(locale: "en" | "zh-CN", cite: ChatCitationContext | undefined): CitationTextOptions {
  if (!cite) return {};
  const labels = locale === "zh-CN" ? BRIEF_LABELS_ZH : BRIEF_LABELS_EN;
  const doc = { pageLabels: cite.pageLabels ? [...cite.pageLabels] : undefined };
  const read = cite.read;
  return {
    pageRef: (page) => pageRef(doc, page, labels),
    pagesText: locale === "zh-CN" ? (refs) => `第 ${refs} 页` : undefined,
    verdict: read ? (c, markdown) => citationExportReason(read(markdown, c)?.status ?? "pending", locale) : undefined,
  };
}

/**
 * The brief.
 *
 * Entries are numbered once, in the order they were written, and the number
 * is reused in the evidence section so a quote can be matched to its claim
 * without the file being read twice.
 */
export function briefToMarkdown(
  doc: LoadedDocument,
  entries: readonly BriefEntry[],
  labels: BriefLabels = BRIEF_LABELS_EN,
  now: Date = new Date(),
  /** How a kept answer's citations are written out: its pages' printed numbers, and what each check found (51.0). */
  cite: CitationTextOptions = {},
): string {
  const heading = doc.title?.trim() || doc.name;
  const standing = entries.filter((e) => e.trust !== "retracted");
  const conclusions = standing.filter((e) => TRUST_KNOWN.has(e.trust) && e.trust !== "unverified");
  const toRecheck = standing.filter((e) => !conclusions.includes(e));
  const numberOf = new Map(standing.map((e, i) => [e.finding.id, i + 1] as const));

  const lines: string[] = [`# ${heading} — ${labels.title}`, ""];
  lines.push(
    `**${labels.document}:** ${doc.name} · ${doc.totalPages} ${labels.pages}` +
      (doc.stamp ? ` · ${doc.stamp}` : ""),
    `**${labels.exported}:** ${now.toLocaleString()}`,
    "",
    "---",
    "",
  );

  lines.push(`## ${labels.conclusions}`, "");
  if (conclusions.length === 0) lines.push(labels.nothingHere, "");
  for (const { finding, trust } of conclusions) {
    const n = numberOf.get(finding.id)!;
    const reason = labels.trust[trust as Exclude<Trust, "retracted">];
    lines.push(
      `**${n}.** ${finding.claim} — ${labels.page(pagesRef(doc, finding.pages, labels))} · _${reason}_`,
    );
    if (finding.body) {
      lines.push("", `   _${labels.keptFromAnswer}:_`, "");
      for (const line of citationsToText(finding.body, cite).split(/\r?\n/)) lines.push(line ? `   ${line}` : "");
    }
    lines.push("");
  }

  lines.push(`## ${labels.evidence}`, "");
  const withEvidence = conclusions.filter((e) => e.finding.evidence.trim());
  if (withEvidence.length === 0) lines.push(labels.nothingHere, "");
  for (const { finding } of withEvidence) {
    const n = numberOf.get(finding.id)!;
    lines.push(`**${n}.** ${labels.page(pagesRef(doc, finding.pages, labels))}`, "");
    lines.push(...quote(finding.evidence), "");
  }

  lines.push(`## ${labels.toRecheck}`, "");
  if (toRecheck.length === 0) lines.push(labels.nothingHere, "");
  for (const { finding, trust } of toRecheck) {
    const n = numberOf.get(finding.id)!;
    const reason = labels.trust[trust as Exclude<Trust, "retracted">];
    lines.push(
      `**${n}.** ${finding.claim} — ${labels.page(pagesRef(doc, finding.pages, labels))} · _${reason}_`,
    );
    if (finding.evidence.trim()) lines.push("", ...quote(finding.evidence).map((l) => `   ${l}`));
    lines.push("");
  }

  return dollarFormulas(lines.join("\n")).trimEnd() + "\n";
}
