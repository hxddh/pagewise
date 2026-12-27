import type { DocHeading } from "./types";

/** How far down its page each heading stands, 0 to 1, for those that could be found. */
export type HeadingTops = ReadonlyMap<DocHeading, number>;

/** The outline in reading order: by page, and on a page from the top down. */
export type HeadingOrder = ReadonlyArray<{ index: number; page: number; top: number }>;

/**
 * Of the headings on a page whose place is not known, the first begins the page (49.0) and the rest begin somewhere
 * on it: they are behind the reader once the page is.
 */
export function headingOrder(outline: readonly DocHeading[], tops?: HeadingTops): HeadingOrder {
  const seen = new Set<number>();
  return outline
    .map((h, index) => {
      const top = tops?.get(h) ?? (seen.has(h.page) ? Infinity : 0);
      seen.add(h.page);
      return { index, page: h.page, top };
    })
    .sort((a, b) => a.page - b.page || (a.top === b.top ? a.index - b.index : a.top - b.top));
}

/**
 * Which outline entry is the reader currently inside?
 *
 * The last one at or above where they read (55.0). Until then it was the first on the page, so a page that ends
 * one section and begins another named the wrong one until it was turned. Before the first
 * heading — a cover or a title page — nothing is active, which is honest: the
 * reader is not in a section yet.
 *
 * Returns an index into `outline`, or -1.
 */
export function headingAt(order: HeadingOrder, page: number, fraction = 0): number {
  let [lo, hi] = [0, order.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const h = order[mid]!;
    if (h.page < page || (h.page === page && h.top <= fraction)) lo = mid + 1;
    else hi = mid;
  }
  return order[lo - 1]?.index ?? -1;
}

/** The same for a page alone: where it begins. */
export function activeHeadingIndex(outline: readonly DocHeading[], page: number): number {
  return headingAt(headingOrder(outline), page);
}

/** Who each outline entry belongs under, and which entries have entries under them (39.0). */
export interface OutlineTree {
  /** The nearest earlier entry at a shallower level, or -1 at the top. */
  parent: number[];
  /** Whether the next entry is deeper, i.e. this one folds. */
  hasChildren: boolean[];
}

export function outlineTree(outline: readonly DocHeading[]): OutlineTree {
  // A malformed level (0, negative) is top level, as the sidebar draws it.
  const level = outline.map((h) => Math.max(1, h.level));
  const parent: number[] = [];
  const stack: number[] = [];
  for (let i = 0; i < outline.length; i++) {
    while (stack.length > 0 && level[stack[stack.length - 1]!]! >= level[i]!) stack.pop();
    parent.push(stack.length > 0 ? stack[stack.length - 1]! : -1);
    stack.push(i);
  }
  const hasChildren = level.map((l, i) => i + 1 < level.length && level[i + 1]! > l);
  return { parent, hasChildren };
}

/**
 * The rows a collapsible outline shows (39.0), in order, and which of them are
 * open. By default the path to the reader's section is open — its ancestors and
 * the section itself, or those of every section starting on the page (49.0) —
 * and everything else folded; `overrides` are the entries
 * the reader opened or closed by hand, and win.
 */
export function visibleOutlineRows(
  tree: OutlineTree,
  active: number | readonly number[],
  overrides: ReadonlyMap<number, boolean>,
): { indices: number[]; open: Set<number> } {
  const onPath = new Set<number>();
  for (const at of typeof active === "number" ? [active] : active)
    for (let i = at; i >= 0; i = tree.parent[i]!) onPath.add(i);
  const open = new Set<number>();
  tree.hasChildren.forEach((has, i) => {
    if (has && (overrides.get(i) ?? onPath.has(i))) open.add(i);
  });
  const indices: number[] = [];
  for (let i = 0; i < tree.parent.length; i++) {
    let shown = true;
    for (let p = tree.parent[i]!; p >= 0 && shown; p = tree.parent[p]!) if (!open.has(p)) shown = false;
    if (shown) indices.push(i);
  }
  return { indices, open };
}

/**
 * Drop entries that would render as an empty or unusable row.
 *
 * The outline is synthesized from the page text, so a document can contribute a
 * heading whose title is whitespace or whose page fell outside the document.
 */
export function usableOutline(
  outline: DocHeading[] | undefined,
  totalPages: number,
): DocHeading[] {
  if (!outline) return [];
  return outline.filter(
    (h) =>
      h.title.trim().length > 0 &&
      Number.isInteger(h.page) &&
      h.page >= 1 &&
      (totalPages <= 0 || h.page <= totalPages),
  );
}

/**
 * Which section list wins, of the three a PDF can offer.
 *
 * BOOKMARKS the author wrote are the document's own navigation, curated at the
 * level someone thought you would want to move through it. They win when there
 * are any.
 *
 * TAGGED HEADINGS come next. A tagged PDF marks its own runs of text `H1`..`H6`
 * — also the document's answer, and exhaustive where bookmarks are curated, but
 * it lists every heading rather than the ones worth navigating by.
 *
 * SYNTHESIZED headings are last, because they are a guess: markdown recovered
 * from font sizes, which is what you fall back to when the document says
 * nothing about its own structure. Most documents say nothing.
 *
 * ARBITRATED ONCE, AT LOAD, AND STORED. This used to be a rule every consumer
 * had to remember, and the comment here said so — and they did not: the agent
 * called this function while the outline sidebar and the chat panel read the
 * synthesized list directly. On any PDF with bookmarks the reader and the model
 * were looking at different section names, which is the exact failure this
 * comment warned about. A rule that has to be remembered in four places is not
 * a rule; `load-document.ts` resolves it once and everything downstream reads
 * the winner.
 */
export function preferAuthoredOutline(
  authored: DocHeading[],
  structure: DocHeading[],
  synthesized: DocHeading[],
): DocHeading[] {
  if (authored.length > 0) return authored;
  if (structure.length > 0) return structure;
  return synthesized;
}
