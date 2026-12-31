import type { UIMessage } from "ai";
import { taskLine, taskOfMessage } from "../../lib/asked-task";
import type { TranslateFn } from "../../lib/llm-errors";
import { visibleText } from "../../lib/conversation-search";
import { getPageWiseMetadata, type PageWiseMessageMetadata } from "../../lib/message-metadata";
import { findLastMessage } from "../../lib/messages-utils";

export interface MarginReply {
  messageId: string;
  text: string;
  parts: UIMessage["parts"];
  metadata?: PageWiseMessageMetadata;
}

/**
 * The answer the margin's reply card shows: the newest assistant message, as
 * written, unless the reader dismissed it or a question is still unanswered.
 *
 * It stays until the reader closes it or asks again (52.0). Until then a settled
 * answer that cited the page in view gave its card up for a margin note of some
 * sixty characters: the answer went away as the reader began to read it.
 */
export function marginReplyFor(
  list: readonly UIMessage[],
  opts: { dismissedId: string | null; /** An earlier answer, which the reader followed a citation of (55.0). */ followedId?: string | null },
): MarginReply | null {
  const followed = opts.followedId ? list.find((m) => m.id === opts.followedId && m.role === "assistant") : undefined;
  if (followed) return { messageId: followed.id, text: visibleText(followed), parts: followed.parts, metadata: getPageWiseMetadata(followed) };
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]!;
    if (m.role === "user") return null; // asked, not yet answered: no earlier reply stands in while it streams
    if (m.role !== "assistant") continue;
    if (m.id === opts.dismissedId) return null;
    const raw = visibleText(m);
    if (!raw.trim()) return null;
    return { messageId: m.id, text: raw, parts: m.parts, metadata: getPageWiseMetadata(m) };
  }
  return null;
}

/** What `messageId` answers, or without one the question last asked: the card's heading (58.0). */
export function questionOf(list: readonly UIMessage[], t: TranslateFn, messageId?: string): string | null {
  const end = messageId ? list.findIndex((m) => m.id === messageId) : list.length;
  const asked = findLastMessage(list.slice(0, Math.max(0, end)), (m) => m.role === "user");
  const task = asked && taskOfMessage(asked, t);
  return task ? taskLine(task, t) : (asked && visibleText(asked).trim()) || null;
}

/** The question a failed run leaves without a whole answer (54.0), which the margin has no transcript to show. */
export function failedQuestionIn(list: readonly UIMessage[], t: TranslateFn): string | null {
  return questionOf(list, t);
}
