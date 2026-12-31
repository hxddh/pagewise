import type { UIMessage } from "ai";
import { dropEmptyPartMessages, stripStaleScreenshotParts } from "./messages-utils";
import {
  pruneToolOutputsForHistory,
  sanitizeDanglingToolParts,
} from "./prune-chat-history";

/** The first lines of a page, in what stands for a read of it (`compactToolOutput`). */
const DIGEST = /^(\[Read pages? [^[\]]*?, \d+ chars): [\s\S]*( — read again to quote verbatim\])$/;

/**
 * Sanitize dangling tools and compact bulky tool outputs before writing to disk. `withoutText`: nor the first lines
 * of the pages read, of a document whose text is on the disk only encrypted (59.0).
 */
export function prepareMessagesForPersist(messages: UIMessage[], withoutText = false): UIMessage[] {
  if (withoutText) {
    const bare = prepareMessagesForPersist(messages);
    const strip = (part: UIMessage["parts"][number]) => ("output" in part && typeof part.output === "string" ? { ...part, output: part.output.replace(DIGEST, "$1$2") } : part);
    return bare.map((m) => ({ ...m, parts: m.parts?.map(strip) }) as UIMessage);
  }
  // Never persist stale page screenshots — multi-MB base64 that would also be
  // re-hydrated and re-sent on the next turn.
  return dropEmptyPartMessages(
    stripStaleScreenshotParts(sanitizeDanglingToolParts(pruneToolOutputsForHistory(messages, 0))),
  );
}
