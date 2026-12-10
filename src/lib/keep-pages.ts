import type { UIMessage } from "ai";
import { extractCitations } from "./citations";
import { collectVisitedPages } from "./read-pages";

/**
 * The pages a kept answer is anchored to (v34) — one rule for the panel's Keep,
 * the margin card's and the palette's: the pages its citations name and the
 * pages its run read or looked at, within the document. Until v34 the panel
 * used the pages read and the other two the pages cited, so one answer could
 * be keepable in one place and not in another, on different pages.
 */
export function keepPagesFor(markdown: string, parts: UIMessage["parts"] | undefined, totalPages: number): number[] {
  const pages = new Set<number>([...extractCitations(markdown).flatMap((c) => c.pages), ...collectVisitedPages(parts)]);
  return [...pages].filter((n) => Number.isInteger(n) && n >= 1 && n <= totalPages).sort((a, b) => a - b);
}
