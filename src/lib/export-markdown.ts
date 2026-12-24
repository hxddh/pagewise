import { dollarFormulas } from "./formula-text";
import type { UIMessage } from "ai";
import { isCitationCheckMessage } from "./run-citation-check";
import { isToolUIPart } from "./tool-part";
import { answerAsShown } from "./context-echo";
import { citationsToText, type Citation, type CitationTextOptions } from "./citations";
import type { CitationCheck } from "./citation-check-store";
import { BRIEF_LABELS_EN, BRIEF_LABELS_ZH, pageRef } from "./export-brief";
import { citationExportReason } from "./trust-text";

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

function citationOptions(locale: "en" | "zh-CN", cite: ChatCitationContext | undefined): CitationTextOptions {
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

function messageText(message: UIMessage, cite: CitationTextOptions = {}): string {
  const raw = message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  // Assistant text can carry leaked DSML tool markup that the chat UI strips
  // at render time — exports must strip it too.
  // Citation markers are spelled out: outside the app the quote is the only
  // way back to the passage.
  return (message.role === "assistant" ? citationsToText(answerAsShown(raw), cite) : raw).trim();
}

/** What the reader said while this answer was written (the SDK's steering-message parts, v33). */
function steeringSaid(message: UIMessage): string[] {
  const out: string[] = [];
  for (const p of message.parts) {
    if (p.type !== "steering-message" || isCitationCheckMessage(p.id)) continue;
    const said = p.parts.map((q) => (q.type === "text" ? q.text : "")).join(" ").trim();
    if (said) out.push(said);
  }
  return out;
}

function hasFilePart(message: UIMessage): boolean {
  return message.parts.some((p) => p.type === "file");
}

const CHAT_LABELS = {
  en: { title: "PageWise Chat Export", document: "Document", exported: "Exported", you: "You", assistant: "Assistant",
    steps: (n: number) => `${n} tool step(s)`, image: "(image attachment)" },
  "zh-CN": { title: "PageWise 对话导出", document: "文档", exported: "导出时间", you: "我", assistant: "助手",
    steps: (n: number) => `${n} 个工具步骤`, image: "（图片附件）" },
};

/** The conversation as Markdown, headed in the app's language (v31.4). */
export function chatToMarkdown(
  messages: UIMessage[],
  docName?: string,
  locale: "en" | "zh-CN" = "en",
  cite?: ChatCitationContext,
): string {
  const L = CHAT_LABELS[locale];
  const citeOptions = citationOptions(locale, cite);
  const lines: string[] = [`# ${L.title}`, ""];

  if (docName) {
    lines.push(`**${L.document}:** ${docName}`, "");
  }

  lines.push(`**${L.exported}:** ${new Date().toLocaleString()}`, "", "---", "");

  for (const m of messages) {
    const role = m.role === "user" ? L.you : L.assistant;
    // A correction the reader gave mid-run is theirs: exported as their turn, before the answer it shaped (Codex on #210).
    if (m.role === "assistant") for (const said of steeringSaid(m)) lines.push(`## ${L.you}`, "", said, "");
    const body = messageText(m, citeOptions);
    if (!body && m.role === "assistant") {
      const tools = m.parts.filter((p) => isToolUIPart(p)).length;
      if (tools > 0) {
        lines.push(`## ${role}`, "", `_${L.steps(tools)}_`, "");
        continue;
      }
    }
    // A user turn whose text was reduced to a placeholder still sent an image
    // (page screenshot) — represent it instead of silently dropping the turn.
    if (!body && m.role === "user" && hasFilePart(m)) {
      lines.push(`## ${role}`, "", `_${L.image}_`, "");
      continue;
    }
    if (!body) continue;
    lines.push(`## ${role}`, "", body, "");
  }

  return dollarFormulas(lines.join("\n")).trim() + "\n";
}
