import { CARD_EDGE, type SpotBox } from "./clear-spot";

/** Between a bar and the words beside it. */
const GAP = 8;

/**
 * Where along its row a bar over some words stands (61.0): where it is, unless there are other words under it and, near
 * enough to stand over its own still, a place with none. Its left edge; `view` is what it has to stay in.
 */
export function clearAlong(bar: SpotBox, own: SpotBox, others: readonly SpotBox[], view: Pick<SpotBox, "left" | "right">): number {
  const under = others.filter((w) => w.top < bar.bottom && bar.top < w.bottom && w.left < w.right);
  const width = bar.right - bar.left;
  const places = [bar.left, ...under.flatMap((w) => [w.right + GAP, w.left - GAP - width])].filter(
    (x) =>
      x >= view.left + CARD_EDGE &&
      x + width <= view.right - CARD_EDGE &&
      x < own.right &&
      own.left < x + width &&
      !under.some((w) => w.left < x + width && x < w.right),
  );
  return places.sort((a, b) => Math.abs(a - bar.left) - Math.abs(b - bar.left))[0] ?? bar.left;
}

/** The pages' words in a row of the window. */
export function wordsInRow(top: number, bottom: number): SpotBox[] {
  const meets = (r: DOMRect) => r.top < bottom && top < r.bottom && r.width > 0;
  return [...document.querySelectorAll(".pdf-text-layer-active")]
    .filter((layer) => meets(layer.getBoundingClientRect()))
    .flatMap((layer) => [...layer.querySelectorAll("span:not(.markedContent)")].map((word) => word.getBoundingClientRect()).filter(meets));
}
