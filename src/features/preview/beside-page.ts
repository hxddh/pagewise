import { MARGIN_COLUMN_WIDTH } from "./page-layout";

/** Between the page and the answer, and the answer and the window. */
const GAP = 24;
/** Of the canvas left on the page's other side once it has moved over. */
const LEFT = 24;
/** An answer narrower than this is a list of broken lines; wider, a second page. */
const MIN = 320;
const MAX = 420;
/** The margin the ask button needs, its word and key included, not to touch the page. */
const BUTTON = 100;

export interface BesidePage {
  /** The page leaves no margin for the button's word. */
  tight: boolean;
  /** The column the page's margin holds as it stands. */
  natural: { width: number } | null;
  /** The answer's column: how wide, how far the page moves over for it, and whether the margin's notes still fit. */
  beside: { width: number; shift: number; notes: boolean } | null;
}

/** Whether an answer can stand beside `pages`, the widest page or pair, in a canvas `canvas` px wide (58.0). */
export function besidePage(canvas: number, pages: number): BesidePage {
  const side = (canvas - pages) / 2;
  const tight = pages <= 0 || side < BUTTON;
  if (pages <= 0) return { tight, natural: null, beside: null };
  const standing = Math.floor(side - 2 * GAP);
  const natural = standing >= MIN ? { width: Math.min(MAX, standing) } : null;
  const most = Math.floor(2 * side - LEFT - 2 * GAP);
  if (most < MIN) return { tight, natural, beside: null };
  const width = natural?.width ?? Math.min(MAX, most);
  const shift = Math.max(0, Math.ceil(width + 2 * GAP - side));
  return { tight, natural, beside: { width, shift, notes: side - width - 2 * GAP >= MARGIN_COLUMN_WIDTH } };
}
