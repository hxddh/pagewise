import type { UIMessage } from "ai";
import { getToolName, isToolUIPart } from "./tool-part";
import { LOOK_TOOL, READ_TOOL } from "./document-tool-names";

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
    // A read shortened in history keeps the pages it returned in its summary (prune-chat-history):
    // "[Read pages 2–4, 9, … chars…]". Those, not the pages asked for (Codex on #211).
    if (typeof part.output === "string") {
      for (const p of pagesInSummary(part.output)) if (set.size < MAX_PAGES) set.add(p);
      continue;
    }
    // Cut to the pages its answer cited (39.0): the summary names the rest.
    const others = (part.output as { otherPages?: unknown } | undefined)?.otherPages;
    if (typeof others === "string") for (const p of pagesInSummary(others)) if (set.size < MAX_PAGES) set.add(p);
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

/**
 * The pages a turn read or looked at (v34): `collectReadPages` plus every page
 * a `look` saw — attached as an image or described. A figure checked by eye is
 * as much a page the answer rests on as a page read as text.
 */
export function collectVisitedPages(parts: UIMessage["parts"] | undefined): number[] {
  const set = new Set(collectReadPages(parts));
  if (Array.isArray(parts)) {
    for (const part of parts) {
      if (!isToolUIPart(part) || part.state !== "output-available" || getToolName(part) !== LOOK_TOOL) continue;
      const out = part.output as { page?: unknown; attached?: unknown; description?: unknown } | undefined;
      if (typeof out?.page !== "number" || !Number.isInteger(out.page) || out.page < 1) continue;
      if (out.attached === true || (typeof out.description === "string" && out.description)) set.add(out.page);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * The pages a `read` returned from their first letter to their last (62.0): one cut at the budget, or gone on with from
 * an offset, is as good as unread to who reads the whole document for a question.
 */
export function wholePages(output: unknown, input: unknown): number[] {
  const pages = (output as { pages?: unknown } | undefined)?.pages;
  const late = Number((input as { offset?: unknown } | undefined)?.offset ?? 0) > 0;
  if (!Array.isArray(pages)) return [];
  return (pages as Array<{ page?: unknown; text?: unknown; complete?: unknown }>).flatMap((p, i) =>
    typeof p?.page === "number" && typeof p.text === "string" && p.text && p.complete !== false && !(late && i === 0) ? [p.page] : [],
  );
}

/** The pages a compacted read summary names: "[Read page 3, …" or "[Read pages 1–2, 5, …". */
export function pagesInSummary(summary: string): number[] {
  const m = /^\[Read pages? ([\d–\-, ]+?), \d+ chars/.exec(summary);
  if (!m) return [];
  const out: number[] = [];
  for (const part of m[1]!.split(/,\s*/)) {
    const [a, b] = part.split(/[–-]/).map(Number);
    if (!Number.isInteger(a)) continue;
    const end = Number.isInteger(b) ? b! : a!;
    for (let p = a!; p <= end && out.length < MAX_PAGES; p += 1) out.push(p);
  }
  return out;
}
