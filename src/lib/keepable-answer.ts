import type { UIMessage } from "ai";
import { visibleText } from "./conversation-search";
import { keepPagesFor } from "./keep-pages";

/** The last message, if it is a settled answer citing a page here; an unanswered question has none. */
export function latestKeepableAnswer(
  messages: UIMessage[],
  busy: boolean,
  totalPages: number,
): { messageId: string; markdown: string; parts: UIMessage["parts"] } | null {
  if (busy) return null;
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return null;
  const markdown = visibleText(last).trim();
  if (!markdown) return null;
  // The same pages the panel's Keep anchors to (keep-answer.ts): cited, read or looked at.
  return keepPagesFor(markdown, last.parts, totalPages).length > 0 ? { messageId: last.id, markdown, parts: last.parts } : null;
}
