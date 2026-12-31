/** Between the page and the answer, and the answer and the window. */
const GAP = 24;
/** Of the canvas left on the page's other side once it has moved over. */
const LEFT = 24;
/** An answer narrower than this is a list of broken lines; wider, a second page. */
const MIN = 320;
const MAX = 420;
/** What an answer beside the page takes of the canvas at its narrowest. */
export const BESIDE_ROOM = LEFT + 2 * GAP + MIN;
/** The margin the ask button needs, its word and key included, not to touch the page. */
const BUTTON = 100;

export interface BesidePage {
  /** The page leaves no margin for the button's word. */
  tight: boolean;
  /** The column the page's margin holds as it stands. */
  natural: { width: number } | null;
  /** The answer's column: how wide, and how far the page moves over for it. */
  beside: { width: number; shift: number } | null;
}

/** Whether an answer can stand beside `pages`, the widest page or pair in view, in a canvas `canvas` px wide (58.0). */
export function besidePage(canvas: number, pages: number): BesidePage {
  const side = (canvas - pages) / 2;
  const tight = pages <= 0 || side < BUTTON;
  if (pages <= 0) return { tight, natural: null, beside: null };
  const standing = Math.floor(side - 2 * GAP);
  const natural = standing >= MIN ? { width: Math.min(MAX, standing) } : null;
  const most = Math.floor(2 * side - LEFT - 2 * GAP);
  if (most < MIN) return { tight, natural, beside: null };
  const width = natural?.width ?? Math.min(MAX, most);
  return { tight, natural, beside: { width, shift: Math.max(0, Math.ceil(width + 2 * GAP - side)) } };
}

/**
 * How wide the pages in view are, about the column's middle (59.0). The widest page of the file kept an answer over
 * the corner of every page for one sheet far away.
 */
export function pagesInView(scroller: HTMLElement, column: HTMLElement): number {
  // A page wider than the view: it is scrolled sideways, and nothing stands beside it.
  if (column.offsetWidth > scroller.clientWidth) return column.offsetWidth;
  const top = scroller.scrollTop;
  let half = 0;
  for (const page of column.querySelectorAll<HTMLElement>(".pdf-page-slot")) {
    // `offset*`: where it is laid out, not where it is on its way there.
    if (page.offsetTop >= top + scroller.clientHeight || page.offsetTop + page.offsetHeight <= top) continue;
    half = Math.max(half, Math.abs(page.offsetLeft - column.offsetWidth / 2) + page.offsetWidth / 2);
  }
  return 2 * half;
}
