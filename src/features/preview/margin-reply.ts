import type { UIMessage } from "ai";
import { visibleText } from "../../lib/conversation-search";

export interface MarginReply {
  messageId: string;
  text: string;
  parts: UIMessage["parts"];
}

/**
 * The answer the margin's reply card shows: the newest assistant message, as
 * written, unless the reader dismissed it, a question is still unanswered, or
 * — once settled — the answer already has a card on the page in view.
 *
 * While the answer streams it keeps the card (v34): its first sentence citing
 * the page in view used to swap the card for a margin note mid-sentence, and
 * the rest of the answer was written where the reader was not looking.
 */
export function marginReplyFor(
  list: readonly UIMessage[],
  opts: { dismissedId: string | null; streaming: boolean; hasCardOnPage: (messageId: string) => boolean },
): MarginReply | null {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i]!;
    if (m.role === "user") return null; // asked, not yet answered: no earlier reply stands in while it streams
    if (m.role !== "assistant") continue;
    if (m.id === opts.dismissedId) return null;
    const raw = visibleText(m);
    if (!raw.trim()) return null;
    if (!opts.streaming && opts.hasCardOnPage(m.id)) return null;
    return { messageId: m.id, text: raw, parts: m.parts };
  }
  return null;
}
