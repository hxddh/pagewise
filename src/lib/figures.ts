import type { DocFigure } from "./types";

/** A figure smaller than this is a rule, a bullet or a logo — not a figure. */
const MIN_FIGURE_POINTS = 24;

const isFigure = (f: DocFigure) => f.rect.width >= MIN_FIGURE_POINTS && f.rect.height >= MIN_FIGURE_POINTS;

/** A page's figures, largest first. */
export function figuresOnPage(figures: DocFigure[] | undefined, page: number): DocFigure[] {
  return (figures ?? [])
    .filter((f) => f.page === page && isFigure(f))
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
}

export function pagesWithFigures(figures: DocFigure[] | undefined): number[] {
  return [...new Set((figures ?? []).filter(isFigure).map((f) => f.page))].sort((a, b) => a - b);
}
