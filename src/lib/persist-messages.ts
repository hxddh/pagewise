import type { UIMessage } from "ai";
import { dropEmptyPartMessages, stripStaleScreenshotParts } from "./messages-utils";
import type { PageWiseMessageMetadata } from "./message-metadata";
import {
  pruneToolOutputsForHistory,
  sanitizeDanglingToolParts,
} from "./prune-chat-history";

/** The first lines of a page, in what stands for a read of it (`compactToolOutput`). */
const DIGEST = /^(\[Read pages? [^[\]]*?, \d+ chars): [\s\S]*( — read again to quote verbatim\])$/;

/** What is kept of the document's words beside what was said: the page of each passage, without it (62.0). */
function withoutQuotes(m: UIMessage): UIMessage {
  const kept = m.metadata as PageWiseMessageMetadata | undefined;
  if (!kept?.closest?.quote && !kept?.readOn?.found?.some((f) => f.quote) && !kept?.asked?.selection?.text) return m;
  return {
    ...m,
    metadata: {
      ...kept,
      ...(kept.asked?.selection ? { asked: { ...kept.asked, selection: { ...kept.asked.selection, text: "" } } } : {}),
      ...(kept.closest ? { closest: { page: kept.closest.page, quote: "" } } : {}),
      ...(kept.readOn?.found ? { readOn: { ...kept.readOn, found: kept.readOn.found.map(({ page }) => ({ page })) } } : {}),
    },
  };
}

/** Whether a conversation written without the pages' text has some beside its answers, as 59 to 61 left it. */
export const holdsQuotes = (messages: UIMessage[]): boolean => messages.some((m) => withoutQuotes(m) !== m);

/**
 * Sanitize dangling tools and compact bulky tool outputs before writing to disk. `withoutText`: nor the first lines
 * of the pages read, nor the passages kept with an answer, of a document whose text is on the disk only encrypted (59.0).
 */
export function prepareMessagesForPersist(messages: UIMessage[], withoutText = false): UIMessage[] {
  if (withoutText) {
    const bare = prepareMessagesForPersist(messages);
    const strip = (part: UIMessage["parts"][number]) => ("output" in part && typeof part.output === "string" ? { ...part, output: part.output.replace(DIGEST, "$1$2") } : part);
    return bare.map((m) => ({ ...withoutQuotes(m), parts: m.parts?.map(strip) }) as UIMessage);
  }
  // Never persist stale page screenshots — multi-MB base64 that would also be
  // re-hydrated and re-sent on the next turn.
  return dropEmptyPartMessages(
    stripStaleScreenshotParts(sanitizeDanglingToolParts(pruneToolOutputsForHistory(messages, 0))),
  );
}
