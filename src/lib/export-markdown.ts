import type { UIMessage } from "ai";
import { isToolUIPart } from "./tool-part";
import { stripDsmlToolMarkup } from "./agent-loop-guards";
import { citationsToText } from "./citations";

function messageText(message: UIMessage): string {
  const raw = message.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  // Assistant text can carry leaked DSML tool markup that the chat UI strips
  // at render time — exports must strip it too.
  // Citation markers are spelled out: outside the app the quote is the only
  // way back to the passage.
  return (message.role === "assistant" ? citationsToText(stripDsmlToolMarkup(raw)) : raw).trim();
}

function hasFilePart(message: UIMessage): boolean {
  return message.parts.some((p) => p.type === "file");
}

/** Web-search citations (source-url parts) attached to a message. */
function sourceUrls(message: UIMessage): Array<{ url: string; title?: string }> {
  const out: Array<{ url: string; title?: string }> = [];
  for (const p of message.parts) {
    if (p.type !== "source-url") continue;
    const src = p as { url?: unknown; title?: unknown };
    if (typeof src.url === "string" && src.url) {
      out.push({
        url: src.url,
        ...(typeof src.title === "string" && src.title ? { title: src.title } : {}),
      });
    }
  }
  return out;
}

const CHAT_LABELS = {
  en: { title: "PageWise Chat Export", document: "Document", exported: "Exported", you: "You", assistant: "Assistant",
    steps: (n: number) => `${n} tool step(s)`, image: "(image attachment)", sources: "Sources" },
  "zh-CN": { title: "PageWise 对话导出", document: "文档", exported: "导出时间", you: "我", assistant: "助手",
    steps: (n: number) => `${n} 个工具步骤`, image: "（图片附件）", sources: "来源" },
};

/** The conversation as Markdown, headed in the app's language (v31.4). */
export function chatToMarkdown(messages: UIMessage[], docName?: string, locale: "en" | "zh-CN" = "en"): string {
  const L = CHAT_LABELS[locale];
  const lines: string[] = [`# ${L.title}`, ""];

  if (docName) {
    lines.push(`**${L.document}:** ${docName}`, "");
  }

  lines.push(`**${L.exported}:** ${new Date().toLocaleString()}`, "", "---", "");

  for (const m of messages) {
    const role = m.role === "user" ? L.you : L.assistant;
    const body = messageText(m);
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

    const sources = sourceUrls(m);
    if (sources.length > 0) {
      lines.push(`**${L.sources}:**`, "");
      for (const s of sources) {
        lines.push(`- [${s.title ?? s.url}](${s.url})`);
      }
      lines.push("");
    }
  }

  return lines.join("\n").trim() + "\n";
}
