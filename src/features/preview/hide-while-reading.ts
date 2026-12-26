/** Scrolling has stopped once this long passes without any. */
const STOPPED_MS = 700;
/** How close to the bar, in px, brings it back. */
const NEAR_PX = 96;
/** Less than this in one event is a page settling, not a reader reading on. */
const MIN_DELTA_PX = 2;
/** A scroll this soon after the wheel, a finger or a scroll key is the reader's own. */
const OWN_MS = 400;
const SCROLL_KEYS = new Set([" ", "ArrowDown", "ArrowRight", "PageDown", "End", "j"]);

/**
 * Hide `bar` while the document inside `wrap` is scrolled down (48.0), leave it small
 * when the scroll stops (51.0: back at full size, it covered the lines being read), and
 * show it when the scroll turns back or the pointer comes near. An attribute,
 * not state: this runs on every scroll event, and nothing else changes.
 * Only a scroll the reader makes counts: Next page, a citation or a search hit
 * moves the document too, and the bar blinked out and back each time.
 * With whole pages in view (54.0) nothing scrolls it off the page's last lines,
 * so there it rests small until the pointer comes near.
 */
export function hideWhileReadingOn(wrap: HTMLElement, bar: HTMLElement, wholePages = false): () => void {
  let last: number | null = wrap.querySelector(".pdf-scroller")?.scrollTop ?? null;
  let timer = 0;
  let ownAt = -Infinity;
  let holding = false;
  const rest = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => (bar.dataset.away = "small"), STOPPED_MS);
  };
  const show = () => {
    window.clearTimeout(timer);
    delete bar.dataset.away;
    if (wholePages && !(pointer && near(pointer.x, pointer.y))) rest();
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
    if (!holding && performance.now() - ownAt > OWN_MS) return;
    if (bar.contains(document.activeElement) || (pointer && near(pointer.x, pointer.y))) return;
    bar.dataset.away = "true";
    rest();
  };
  const onMove = (e: PointerEvent) => {
    const was = pointer && near(pointer.x, pointer.y);
    pointer = { x: e.clientX, y: e.clientY };
    const is = near(e.clientX, e.clientY);
    if (is ? bar.dataset.away || wholePages : was && wholePages) show();
  };
  const onLeave = () => {
    pointer = null;
    if (wholePages && !bar.dataset.away) rest();
  };
  const own = () => (ownAt = performance.now());
  const onKey = (e: KeyboardEvent) => SCROLL_KEYS.has(e.key) && own();
  // Dragging the scrollbar: the press lands on the scroller itself.
  const onDown = (e: PointerEvent) => (holding = e.target instanceof HTMLElement && e.target.classList.contains("pdf-scroller"));
  const onUp = () => (holding = false);
  wrap.addEventListener("wheel", own, { passive: true });
  wrap.addEventListener("touchmove", own, { passive: true });
  window.addEventListener("keydown", onKey);
  wrap.addEventListener("pointerdown", onDown);
  window.addEventListener("pointerup", onUp);
  // Captured: a scroll event does not bubble.
  wrap.addEventListener("scroll", onScroll, { capture: true, passive: true });
  wrap.addEventListener("pointermove", onMove, { passive: true });
  wrap.addEventListener("pointerleave", onLeave);
  if (wholePages) rest();
  return () => {
    window.clearTimeout(timer);
    delete bar.dataset.away;
    wrap.removeEventListener("scroll", onScroll, { capture: true });
    wrap.removeEventListener("pointermove", onMove);
    wrap.removeEventListener("pointerleave", onLeave);
    wrap.removeEventListener("wheel", own);
    wrap.removeEventListener("touchmove", own);
    window.removeEventListener("keydown", onKey);
    wrap.removeEventListener("pointerdown", onDown);
    window.removeEventListener("pointerup", onUp);
  };
}
