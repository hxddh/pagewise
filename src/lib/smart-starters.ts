import { getMarks } from "./mark-store";
import { activeHeadingIndex, usableOutline } from "./outline-nav";
import type { DocHeading, LoadedDocument } from "./types";

type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

function clipTitle(raw: string, max = 28): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

/** Headings of what finds its way round a document, not of what it says. */
const APPARATUS =
  /^[\d.\s]*(?:(?:table of )?contents|(?:subject |author )?index|references|bibliography|works cited|acknowledge?ments?|preface|foreword|copyright.*|list of (?:figures|tables).*|目\s*录|目\s*次|索\s*引|参考文献|致\s*谢|前\s*言|序\s*言?|版权.*)$/i;

/**
 * Deterministic, zero-LLM contextual starter prompts for the open document (29.0).
 *
 * Synthesizes three concrete questions from structure already extracted locally:
 * the section being read, tables/figures/annotations in the PDF, and any
 * highlights the reader has already made. Falls back cleanly to page/document
 * starters when a document has no headings or structured elements.
 */
export function buildSmartStarters(
  doc: LoadedDocument | null | undefined,
  previewPage: number | undefined,
  totalPages: number | undefined,
  t: TranslateFn,
  /** The section the reader is in (`readingSection`); without it, the one the page begins with. */
  reading?: DocHeading | null,
): string[] {
  const pages = totalPages ?? doc?.totalPages ?? 0;
  const current = previewPage && previewPage > 0 ? previewPage : 0;

  if (!doc) {
    return [
      current > 0
        ? t("empty.exampleThisPage", { page: current })
        : pages > 1
          ? t("empty.exampleWholeDoc", { count: pages })
          : t("empty.example1"),
      t("empty.example3"),
      t("empty.example2"),
    ];
  }

  const outline = doc.kind === "pdf" ? usableOutline(doc.outline, doc.totalPages) : [];
  const headingIdx = reading === undefined ? activeHeadingIndex(outline, current) : reading ? outline.indexOf(reading) : -1;
  const currentHeading = headingIdx >= 0 ? outline[headingIdx] : undefined;

  // On page 1 and over a list of contents the question is about the document: what stands there is its title (54.0).
  // A section is what the page is about while it is new: here, or running on from the page before (55.0).
  const begun = currentHeading && current - currentHeading.page <= 1 ? currentHeading : undefined;
  const whole = pages > 1 && (current === 1 || (begun !== undefined && APPARATUS.test(begun.title.trim())));
  const first = whole
    ? t("empty.exampleWholeDoc", { count: pages })
    : current > 0 && begun
      ? t("empty.starterSection", {
          page: begun.page,
          title: clipTitle(begun.title),
        })
      : current > 0
        ? t("empty.exampleThisPage", { page: current })
        : pages > 1
          ? t("empty.exampleWholeDoc", { count: pages })
          : t("empty.example1");

  let second = t("empty.example3");
  const annotCount = doc.annotations?.length ?? 0;
  const tablePages = doc.tablePages ?? [];
  // A section still ahead of the reader. It asked to compare the first two headings, a title with a list of contents.
  const sections = outline.filter((h) => h.level <= 2 && h.page > 1 && h !== currentHeading && !APPARATUS.test(h.title.trim()));
  const section = sections.find((h) => h.page > current) ?? sections[0];
  if (annotCount > 0) {
    second = t("empty.starterAnnotations", { count: annotCount });
  } else if (tablePages.length > 0) {
    const nearTable =
      tablePages.find((p) => p === current) ??
      tablePages.find((p) => p > current) ??
      tablePages[0]!;
    second = t("empty.starterTables", { page: nearTable });
  } else if (section) {
    second = t("empty.starterOutline", { title: clipTitle(section.title) });
  }

  let third = t("empty.example2");
  const marks = getMarks(doc.path);
  const figures = doc.figures ?? [];
  if (marks.length > 0) {
    third = t("empty.starterMarks", { count: marks.length });
  } else if (figures.length > 0) {
    const nearFig =
      figures.find((f) => f.page === current) ??
      figures.find((f) => f.page > current) ??
      figures[0]!;
    third = t("empty.starterFigures", { page: nearFig.page });
  }

  // Deduplicate in case two slots resolved to the same string.
  const unique: string[] = [];
  for (const item of [first, second, third, t("empty.example3"), t("empty.example2"), t("empty.example1")]) {
    if (!unique.includes(item)) unique.push(item);
    if (unique.length === 3) break;
  }
  return unique;
}
