/**
 * The assistant's panel and the sidebar slide in and out beside the page (58.0). The pane's outer width moves and
 * its content keeps its own; the page is told the width it will have at once, is fitted to it a single time, and
 * glides there (`PageScroller`). Read frame by frame, the page was fitted twice and jumped before it moved.
 */
const slides = new Map<HTMLElement, { motion?: Animation; done: () => void }>();
const readers = new Set<() => void>();

export const panesSliding = () => slides.size > 0;

const tell = () => {
  for (const read of [...readers]) read();
};

/** How panes and the page beside them move: the app's own step and easing, `null` for a reader who wants no motion. */
export function paneTiming(): { duration: number; easing: string } | null {
  if (typeof document.body.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return null;
  const [, time = "180", unit, easing] =
    /^([\d.]+)(m?s)\s+(.+)$/.exec(getComputedStyle(document.documentElement).getPropertyValue("--transition").trim()) ?? [];
  return { duration: Number(time) * (unit === "s" ? 1000 : 1), easing: easing ?? "ease-out" };
}

/** `read` whenever `node` has a new size to keep: as a slide begins, laid out as it will end, and not while it runs. */
export function observeSettled(node: Element, read: () => void): () => void {
  const ro = new ResizeObserver(() => {
    if (!panesSliding()) read();
  });
  ro.observe(node);
  readers.add(read);
  return () => {
    ro.disconnect();
    readers.delete(read);
  };
}

/** After the commit that opened or closed `pane` (`data-closed`), before it is drawn. `done` once it stands still. */
export function slidePane(pane: HTMLElement, done: () => void): void {
  // One caught on its way goes on from where it is, and the others with it: all end together.
  const from = new Map([...slides.keys()].map((el) => [el, el.getBoundingClientRect().width]));
  for (const { motion } of slides.values()) motion?.cancel();
  const closed = pane.hasAttribute("data-closed");
  pane.removeAttribute("data-closed");
  const { width } = pane.getBoundingClientRect();
  pane.style.setProperty("--pane-width", `${pane.clientWidth}px`);
  pane.toggleAttribute("data-closed", closed);
  if (!from.has(pane)) from.set(pane, closed ? width : 0);
  slides.set(pane, { done });

  const timing = paneTiming();
  if (!timing) return settle();
  tell();
  for (const [el, slide] of slides) {
    const to = el.getBoundingClientRect().width;
    el.dataset.sliding = "";
    slide.motion = el.animate([{ width: `${from.get(el)}px`, minWidth: 0 }, { width: `${to}px`, minWidth: 0 }], timing);
    slide.motion.onfinish = settle;
  }
}

function settle(): void {
  const ended = [...slides];
  slides.clear();
  for (const [el, { motion, done }] of ended) {
    motion?.cancel();
    delete el.dataset.sliding;
    el.style.removeProperty("--pane-width");
    done();
  }
  tell();
}

/** A pane taken off the page with its document ends with it. */
export function dropPane(pane: HTMLElement): void {
  if (slides.has(pane)) settle();
}
