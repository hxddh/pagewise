import type { UIMessage } from "ai";
import { answerTextParts } from "./citation-fixes";

/**
 * Finding something you already read, in a conversation you have scrolled past.
 *
 * Twenty turns into a document session the answer worth re-reading is far above
 * the fold, and until now the only way back to it was the mouse — 7.3 added
 * Alt+Up/Down, which walks one turn at a time and is no help when you remember
 * a word rather than a position.
 *
 * Deliberately not fuzzy. A reader searching their own conversation is looking
 * for a phrase they remember seeing; ranking that by edit distance turns an
 * exact recollection into a guess. Case-insensitive substring is what the
 * browser's own find does, and it is what people expect.
 */

export interface MessageMatch {
  id: string;
  /** Where in the visible text the first hit falls — for scrolling to it. */
  index: number;
  /** Enough surrounding text to recognise the hit without opening the turn. */
  excerpt: string;
}

const EXCERPT_BEFORE = 30;
const EXCERPT_AFTER = 60;

/**
 * The text of a message as the reader sees it.
 *
 * Only `text` parts. Reasoning is collapsed behind a fold and tool results are
 * machinery — matching them would send the reader to a turn where the word they
 * searched for is nowhere visible.
 */
export function visibleText(message: UIMessage): string {
  const parts = Array.isArray(message.parts) ? message.parts.filter(Boolean) : [];
  // An assistant answer as the chat shows it: corrections placed, no `〔…〕 → …` lines (47.0).
  const finished = (message.metadata as { finishedAt?: unknown } | undefined)?.finishedAt != null;
  const text =
    message.role === "assistant"
      ? // Apart, as the chat shows them (60.0): words written after a correction ran on in the bullet it broke off.
        answerTextParts(parts as Array<{ type: string; text?: string; id?: string }>, finished).join("\n\n")
      : parts
          .filter((p): p is { type: "text"; text: string } => p?.type === "text")
          .map((p) => p.text)
          .join("\n");
  if (text) return text;
  const legacy = (message as { content?: unknown }).content;
  return typeof legacy === "string" ? legacy : "";
}

export function searchMessages(
  messages: readonly UIMessage[],
  query: string,
  /** What stands in place of a message's own words (59.0): a checklist's name and items. */
  shown?: (message: UIMessage) => string | null,
): MessageMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const out: MessageMatch[] = [];
  for (const message of messages) {
    const text = shown?.(message) ?? visibleText(message);
    const index = text.toLowerCase().indexOf(needle);
    if (index < 0) continue;
    const from = Math.max(0, index - EXCERPT_BEFORE);
    const to = Math.min(text.length, index + needle.length + EXCERPT_AFTER);
    out.push({
      id: message.id,
      index,
      excerpt: `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`,
    });
  }
  return out;
}

