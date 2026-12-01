import type { UIMessage } from "ai";
import { getToolName, isToolUIPart } from "./tool-part";
import { READ_TOOL } from "./document-tool-names";

/** Bound on the trail, however much a run read. */
const MAX_PAGES = 300;

/**
 * The distinct, sorted pages an assistant turn actually read: those a `read`
 * result returned text for. Pages it was asked for but did not return — past
 * the budget, out of scans, unreadable — are not claimed. Pure, for the "pages
 * read" trail under an answer.
 */
export function collectReadPages(parts: UIMessage["parts"] | undefined): number[] {
  if (!Array.isArray(parts)) return [];
  const set = new Set<number>();
  for (const part of parts) {
    if (!isToolUIPart(part) || part.state !== "output-available" || getToolName(part) !== READ_TOOL) continue;
    const pages = (part.output as { pages?: unknown } | undefined)?.pages;
    if (!Array.isArray(pages)) continue;
    for (const p of pages as Array<{ page?: unknown; text?: unknown }>) {
      if (set.size >= MAX_PAGES) break;
      if (typeof p?.page === "number" && Number.isInteger(p.page) && p.page > 0 && typeof p.text === "string" && p.text) {
        set.add(p.page);
      }
    }
  }
  return [...set].sort((a, b) => a - b);
}
