/** Scrolling has stopped once this long passes without any. */
const STOPPED_MS = 700;
/** How close to the bar, in px, brings it back. */
const NEAR_PX = 96;
/** Less than this in one event is a page settling, not a reader reading on. */
const MIN_DELTA_PX = 2;

/**
 * Hide `bar` while the document inside `wrap` is scrolled down (48.0); show it
 * when the scroll stops or turns back, or the pointer comes near. An attribute,
 * not state: this runs on every scroll event, and nothing else changes.
 */
export function hideWhileReadingOn(wrap: HTMLElement, bar: HTMLElement): () => void {
  let last: number | null = null;
  let timer = 0;
  const show = () => {
    window.clearTimeout(timer);
    delete bar.dataset.away;
  };
  const near = (x: number, y: number) => {
    const r = bar.getBoundingClientRect();
    return x > r.left - NEAR_PX && x < r.right + NEAR_PX && y > r.top - NEAR_PX && y < r.bottom + NEAR_PX;
  };
  let pointer: { x: number; y: number } | null = null;
  const onScroll = (e: Event) => {
    const scroller = e.target;
    if (!(scroller instanceof HTMLElement) || !scroller.classList.contains("pdf-scroller")) return;
    const delta = last === null ? 0 : scroller.scrollTop - last;
    last = scroller.scrollTop;
    if (delta < -MIN_DELTA_PX) return show();
    if (delta <= MIN_DELTA_PX) return;
    if (bar.contains(document.activeElement) || (pointer && near(pointer.x, pointer.y))) return;
    bar.dataset.away = "true";
    window.clearTimeout(timer);
    timer = window.setTimeout(show, STOPPED_MS);
  };
  const onMove = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (bar.dataset.away && near(e.clientX, e.clientY)) show();
  };
  const onLeave = () => (pointer = null);
  // Captured: a scroll event does not bubble.
  wrap.addEventListener("scroll", onScroll, { capture: true, passive: true });
  wrap.addEventListener("pointermove", onMove, { passive: true });
  wrap.addEventListener("pointerleave", onLeave);
  return () => {
    show();
    wrap.removeEventListener("scroll", onScroll, { capture: true });
    wrap.removeEventListener("pointermove", onMove);
    wrap.removeEventListener("pointerleave", onLeave);
  };
}
