import type { DocHeading } from "./types";

export interface SectionRange {
  title: string;
  startPage: number;
  /** Inclusive. The page the next heading starts on, or the last page. */
  endPage: number;
}

/**
 * Where a section starts and ends.
 *
 * A heading owns everything until the next heading at the same level or
 * shallower — a subsection does not end its parent. It ends on the page the
 * next heading starts on, since a heading rarely sits at the top of its page
 * and the section's tail shares it. The last section runs to the end of the
 * document.
 */
export function sectionRange(
  outline: DocHeading[],
  index: number,
  totalPages: number,
): SectionRange | null {
  const heading = outline[index];
  if (!heading) return null;
  // A heading pointing past the end of the document cannot define a section.
  // Clamping it would invent a range over pages it never covered.
  if (totalPages > 0 && heading.page > totalPages) return null;

  let endPage = totalPages;
  for (let i = index + 1; i < outline.length; i++) {
    const next = outline[i]!;
    if (next.level > heading.level) continue;
    // Both may share the successor's first page; the tail of this one is there.
    endPage = Math.max(heading.page, next.page);
    break;
  }

  return {
    title: heading.title,
    startPage: heading.page,
    endPage: Math.max(heading.page, Math.min(endPage, totalPages)),
  };
}

/**
 * Find the section a request names.
 *
 * The model quotes a heading as it appeared in the outline, but rarely
 * character-for-character — it drops a numeric prefix, keeps only the words,
 * or adds some of its own. Exact match wins; then the shortest heading
 * containing the request, so "Kompaktheit" prefers the section over a longer
 * heading mentioning it; then the longest heading the request contains, so
 * "Statistical Methods section" is "Statistical Methods", not "Methods".
 *
 * When several headings share the chosen title (every chapter's "Exercises"),
 * `at` picks the one whose section contains `at.page`; otherwise the first.
 * Returns an index into `outline`, or -1.
 */
export function findSectionIndex(
  outline: DocHeading[],
  query: string,
  at?: { page: number; totalPages: number },
): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return -1;

  const titles = outline.map((h) => h.title.trim().toLowerCase());
  const pick = (title: string | undefined): number => {
    if (title === undefined) return -1;
    const same = titles.flatMap((t, i) => (t === title ? [i] : []));
    if (at && same.length > 1) {
      const inside = same.find((i) => {
        const range = sectionRange(outline, i, at.totalPages);
        return range !== null && range.startPage <= at.page && at.page <= range.endPage;
      });
      if (inside !== undefined) return inside;
    }
    return same[0]!;
  };

  if (titles.includes(needle)) return pick(needle);
  const containing = titles.filter((t) => t.includes(needle));
  if (containing.length > 0) {
    return pick(containing.reduce((a, b) => (b.length < a.length ? b : a)));
  }
  const contained = titles.filter((t) => t && needle.includes(t));
  return pick(contained.reduce<string | undefined>((a, b) => (a === undefined || b.length > a.length ? b : a), undefined));
}
