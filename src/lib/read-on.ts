/**
 * Reading the rest of the document for a question (62.0): what is known of it before it starts, how far it
 * is while it goes, and what it leaves with the answer when it is stopped. The reading is `read-sweep.ts`.
 */
import type { PageWiseMessageMetadata, PageWiseUIMessage } from "./message-metadata";
import { compressPageRanges } from "./page-ranges";
import { collectVisitedPages } from "./read-pages";

/** A passage that bears on the question, in the page's own words; none where the model's were not on the page. */
export interface FoundPassage {
  page: number;
  quote?: string;
}

/** What had been read for a question, by the answer it is asked again over. */
export interface ReadSoFar {
  pages: number[];
  found: FoundPassage[];
  /** What that answer said. */
  said: string;
}

/** Kept with an answer that had not read it all: what going on takes, and what was read of it already. */
export interface ReadOn {
  /** About what the pages left cost to read. */
  tokens: number;
  /** The pages read for this question, as ranges, and what they had; absent before any reading on. */
  pages?: string;
  found?: FoundPassage[];
  /** The file they were read in. */
  identity?: string;
}

const SAID_CHARS = 2_000;

function pagesIn(ranges: string): number[] {
  return ranges.split(",").flatMap((part) => {
    const [a, b = a] = part.trim().split(/[–-]/).map(Number);
    // Of nothing, `Number` makes page 0.
    return a! >= 1 && Number.isInteger(a) && Number.isInteger(b) ? Array.from({ length: Math.max(0, b! - a! + 1) }, (_, i) => a! + i) : [];
  });
}

/** What `answer` had read for its question; of another file, nothing. */
export function readSoFar(answer: PageWiseUIMessage | undefined, identity: string | undefined): ReadSoFar {
  const meta = answer?.metadata;
  const kept = meta?.readOn;
  if (!answer || (kept?.pages && kept.identity !== identity)) return { pages: [], found: [], said: "" };
  return {
    pages: [...new Set([...collectVisitedPages(answer.parts), ...(meta?.openingPages ?? []), ...pagesIn(kept?.pages ?? "")])].sort((a, b) => a - b),
    found: kept?.found ?? [],
    said: answer.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n").trim().slice(0, SAID_CHARS),
  };
}

export const readOnOf = (so: Pick<ReadSoFar, "pages" | "found">, tokens: number, identity: string | undefined): ReadOn => ({
  tokens,
  pages: compressPageRanges(so.pages),
  ...(so.found.length > 0 ? { found: so.found } : {}),
  ...(identity ? { identity } : {}),
});

/** What a reading that did not come to an answer got to: the answer put back says so. */
let stoppedAt: Pick<PageWiseMessageMetadata, "coverage" | "readOn"> | null = null;
export function noteStoppedAt(at: typeof stoppedAt): void {
  stoppedAt = at;
}
export function takeStoppedAt(): typeof stoppedAt {
  const at = stoppedAt;
  stoppedAt = null;
  return at;
}

export interface ReadingOn {
  read: number;
  of: number;
  found: number;
}
let now: ReadingOn | null = null;
const listeners = new Set<() => void>();
export function noteReadingOn(next: ReadingOn | null): void {
  now = next;
  for (const fn of listeners) fn();
}
export const readingOn = (): ReadingOn | null => now;
export function subscribeReadingOn(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** "Reading it all · page 136 of 312 · 2 passages found": the line while it goes. */
export function readingOnLine({ read, of, found }: ReadingOn, t: (key: string, vars?: Record<string, string | number>) => string): string {
  return [t("agent.readingAll", { read, total: of }), ...(found > 0 ? [t("agent.readingFound", { count: found })] : [])].join(" · ");
}
