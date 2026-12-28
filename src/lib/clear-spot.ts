/** A box in the window, in CSS pixels. */
export interface SpotBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where a card goes when its usual place would cover the words it is about: on this side of them, `left` across. */
export interface ClearSpot {
  side: "top" | "bottom" | "left" | "right";
  /** The card's left edge above or below the words; its top edge beside them. */
  along: number;
}

/** Between a card and what it hangs from, and between it and the window's edge: `AnchoredMenu`'s own. */
export const CARD_GAP = 4;
export const CARD_EDGE = 8;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const meet = (a: SpotBox, b: SpotBox) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The box round all of them. */
export function around(boxes: readonly SpotBox[]): SpotBox {
  return {
    left: Math.min(...boxes.map((b) => b.left)),
    top: Math.min(...boxes.map((b) => b.top)),
    right: Math.max(...boxes.map((b) => b.right)),
    bottom: Math.max(...boxes.map((b) => b.bottom)),
  };
}

/**
 * A place for a card that does not cover `words` (56.0), or `null` to leave it where it is: under its anchor, its
 * right edge to the anchor's, unless that covers them or is off the screen — or nowhere on it is clear of them.
 */
export function clearSpot(
  anchor: SpotBox,
  card: { width: number; height: number },
  view: { width: number; height: number },
  words: readonly SpotBox[],
): ClearSpot | null {
  if (words.length === 0) return null;
  const { width: w, height: h } = card;
  const maxLeft = Math.max(CARD_EDGE, view.width - CARD_EDGE - w);
  const maxTop = Math.max(CARD_EDGE, view.height - CARD_EDGE - h);
  const left = clamp(anchor.right - w, CARD_EDGE, maxLeft);
  const below = anchor.bottom + CARD_GAP;
  const top = below <= maxTop || anchor.top - CARD_GAP - h < CARD_EDGE ? below : anchor.top - CARD_GAP - h;
  const box = (x: number, y: number): SpotBox => ({ left: x, top: y, right: x + w, bottom: y + h });
  // An anchor scrolled out of the window takes its card with it.
  const seen = meet(anchor, { left: 0, top: 0, right: view.width, bottom: view.height });
  if (seen && !words.some((r) => meet(box(left, top), r))) return null;
  const all = around(words);
  if (all.bottom + CARD_GAP <= maxTop && all.bottom > 0) return { side: "bottom", along: left };
  if (all.top - CARD_GAP - h >= CARD_EDGE && all.top < view.height) return { side: "top", along: left };
  const along = clamp(all.top, CARD_EDGE, maxTop);
  if (all.right + CARD_GAP <= maxLeft) return { side: "right", along };
  if (all.left - CARD_GAP - w >= CARD_EDGE) return { side: "left", along };
  return null;
}
