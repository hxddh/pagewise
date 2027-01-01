/**
 * Dragging a selection over a page whose words are islands (52.0).
 *
 * A text layer is absolutely placed runs with nothing between them. When the pointer is off the words — an
 * indent, a margin, the gutter between two columns, the blank after a paragraph — the engine picks some
 * character by document order, often the page's last: half a page turned blue, and each engine did it
 * differently. Here every point of a drag means the nearest character a reader would mean: on its own line,
 * in its own column, preferring the column the drag began in. The whole drag is placed here, because an
 * engine that has begun one goes on ending it by its own rule; double and triple clicks stay the engine's.
 */

import { lettersBox } from "../../lib/letter-places";

export interface Run {
  l: number;
  r: number;
  t: number;
  b: number;
  /** How far this run's column reaches, from the runs above and below it. */
  colL: number;
  colR: number;
}

/** Lines looked at on each side for how wide a run's column is. */
const COLUMN_LINES = 4;

export function withColumns(boxes: ReadonlyArray<{ l: number; r: number; t: number; b: number }>): Run[] {
  const sorted = boxes.map((box, i) => ({ box, i })).sort((a, b) => a.box.t - b.box.t);
  const out: Run[] = new Array<Run>(boxes.length);
  for (let i = 0; i < sorted.length; i += 1) {
    const { box, i: at } = sorted[i]!;
    const h = box.b - box.t;
    let [colL, colR] = [box.l, box.r];
    const look = (o: (typeof sorted)[number]["box"]) => {
      const shared = Math.min(o.r, box.r) - Math.max(o.l, box.l);
      const oh = o.b - o.t;
      if (oh > h * 1.3 || oh < h * 0.7 || shared < Math.min(o.r - o.l, box.r - box.l) / 2) return;
      colL = Math.min(colL, o.l);
      colR = Math.max(colR, o.r);
    };
    const reach = h * 1.6 * COLUMN_LINES;
    for (let j = i - 1; j >= 0 && box.t - sorted[j]!.box.t < reach; j -= 1) look(sorted[j]!.box);
    for (let j = i + 1; j < sorted.length && sorted[j]!.box.t - box.t < reach; j += 1) look(sorted[j]!.box);
    out[at] = { ...box, colL, colR };
  }
  return out;
}

const outside = (v: number, lo: number, hi: number) => Math.max(lo - v, v - hi, 0);

/** The run a point means, or -1 when there are none. `from`: the run the drag began in. */
export function runAt(runs: readonly Run[], x: number, y: number, from: Run | null): number {
  let best = -1;
  let least = Infinity;
  runs.forEach((run, i) => {
    const h = run.b - run.t;
    // A line's own blank reaches halfway to the next line.
    const off = Math.max(outside(y, run.t, run.b) - h * 0.3, 0);
    const aside = !from || (run.colL < from.colR && run.colR > from.colL) ? 0 : h * 1.5;
    const cost = off * 3 + outside(x, run.colL, run.colR) + outside(x, run.l, run.r) * 0.01 + aside;
    if (cost < least) [least, best] = [cost, i];
  });
  return best;
}

interface Layer {
  el: HTMLElement;
  nodes: Text[];
  runs: Run[];
  /** The layer's place when read: scrolling moves it, not its runs. */
  x: number;
  y: number;
  width: number;
}

/** A run turned on its side, a table's heading or a chart's label: its characters do not run across the screen. */
function turned(run: Element | null | undefined): boolean {
  const angle = Number.parseFloat((run as HTMLElement | null)?.style?.getPropertyValue("--rotate") || "0");
  return Math.abs(Math.sin((angle * Math.PI) / 360)) > 0.09; // about ten degrees either way
}

function readLayer(el: HTMLElement): Layer {
  const at = el.getBoundingClientRect();
  const nodes: Text[] = [];
  const boxes: Array<{ l: number; r: number; t: number; b: number }> = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const box = n.nodeValue?.trim() && !turned(n.parentElement) ? n.parentElement?.getBoundingClientRect() : null;
    if (!box || box.width < 1 || box.height < 1) continue;
    nodes.push(n as Text);
    boxes.push({ l: box.left - at.left, r: box.right - at.left, t: box.top - at.top, b: box.bottom - at.top });
  }
  return { el, nodes, runs: withColumns(boxes), x: at.left, y: at.top, width: at.width };
}

/** The character boundary nearest `x` in a run. */
function offsetAt(node: Text, x: number): number {
  const range = document.createRange();
  range.setStart(node, 0);
  // How far the first `i` characters reach, from the side the run is read from: Hebrew and Arabic fill leftward.
  const span = node.parentElement!;
  const rtl = span.dir === "rtl";
  const at = rtl ? -x : x;
  const reach = (i: number) => {
    range.setEnd(node, i);
    if (i === 0) return rtl ? -span.getBoundingClientRect().right : span.getBoundingClientRect().left;
    const box = lettersBox(range) ?? range.getBoundingClientRect();
    return rtl ? -box.left : box.right;
  };
  let [lo, hi] = [0, node.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (reach(mid) < at) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && at - reach(lo - 1) < reach(lo) - at ? lo - 1 : lo;
}

/** This near the scroller's edge a drag scrolls it: a full-screen window has nothing beyond its edge to drag to. */
const EDGE = 20;
/** Pixels a second for each pixel past where scrolling begins, and the most. */
const EDGE_SPEED = 14;
const EDGE_MAX = 1800;
/** An engine that scrolls by itself during a drag is left to it: Chromium does, WebKit only when it began the drag. */
const ENGINE_HAD_MS = 200;

/** How fast a drag at `at` scrolls between `lo` and `hi`. A drag begun inside the edge has to go further out first. */
export function edgeSpeed(at: number, lo: number, hi: number, from: number): number {
  const first = Math.max(lo, Math.min(lo + EDGE, from - EDGE / 2));
  const last = Math.min(hi, Math.max(hi - EDGE, from + EDGE / 2));
  const past = at < first ? at - first : at > last ? at - last : 0;
  return Math.max(-EDGE_MAX, Math.min(EDGE_MAX, past * EDGE_SPEED));
}

function scrollerOf(el: Element): HTMLElement | null {
  for (let e = el.parentElement; e; e = e.parentElement) {
    if (e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  }
  return null;
}

const LAYER = ".pdf-text-layer-active";

/** Start listening for drags over the pages in `container()`. Returns a function that stops. */
export function watchWordDrags(container: () => HTMLElement | null): () => void {
  let from: { layer: HTMLElement; run: Run } | null = null;
  let last: { x: number; y: number } | null = null;
  let read = new Map<HTMLElement, Layer>();
  let frame = 0;

  /** Scrolls while the pointer is held at or past the scroller's edge; `onScroll` then moves the selection's end. */
  const scrollAtEdge = (el: HTMLElement, press: { x: number; y: number }) => {
    cancelAnimationFrame(frame);
    let then = performance.now();
    let engineAt = then - ENGINE_HAD_MS;
    let [left, top] = [el.scrollLeft, el.scrollTop];
    const step = (now: number) => {
      if (!from) return;
      frame = requestAnimationFrame(step);
      // A frame can be stamped before the press it follows.
      const seconds = Math.max(0, Math.min(now - then, 50)) / 1000;
      then = now;
      if (Math.abs(el.scrollTop - top) > 1 || Math.abs(el.scrollLeft - left) > 1) engineAt = now;
      [left, top] = [el.scrollLeft, el.scrollTop];
      if (!last || now - engineAt < ENGINE_HAD_MS) return;
      const box = el.getBoundingClientRect();
      const dx = edgeSpeed(last.x, box.left, box.left + el.clientWidth, press.x) * seconds;
      const dy = edgeSpeed(last.y, box.top, box.top + el.clientHeight, press.y) * seconds;
      if (dx === 0 && dy === 0) return;
      el.scrollBy(dx, dy);
      [left, top] = [el.scrollLeft, el.scrollTop];
    };
    frame = requestAnimationFrame(step);
  };

  const place = (x: number, y: number): { node: Text; offset: number; layer: HTMLElement; run: Run } | null => {
    let el: HTMLElement | null = null;
    let least = Infinity;
    for (const l of container()?.querySelectorAll<HTMLElement>(LAYER) ?? []) {
      const b = l.getBoundingClientRect();
      const d = outside(x, b.left, b.right) + outside(y, b.top, b.bottom);
      if (d < least) [least, el] = [d, l];
    }
    // A page shown turned has its lines running down the screen, or backwards: the engine's own rule stays.
    if (!el || /90|180|270/.test(el.dataset.mainRotation ?? "")) return null;
    const at = el.getBoundingClientRect();
    let layer = read.get(el);
    if (!layer || layer.width !== at.width || !layer.nodes[0]?.isConnected) read.set(el, (layer = readLayer(el)));
    const i = runAt(layer.runs, x - at.left, y - at.top, from?.layer === el ? from.run : null);
    const node = layer.nodes[i];
    return node ? { node, offset: offsetAt(node, x), layer: el, run: layer.runs[i]! } : null;
  };

  const onDown = (e: MouseEvent) => {
    from = last = null;
    read = new Map();
    if (e.button !== 0 || e.detail > 1 || e.shiftKey || e.ctrlKey || !(e.target instanceof Element)) return;
    if (!container()?.contains(e.target) || !e.target.closest(LAYER) || turned(e.target)) return;
    const at = place(e.clientX, e.clientY);
    if (!at) return;
    from = { layer: at.layer, run: at.run };
    e.preventDefault();
    // What the press would have done by itself: the focus leaves the field it was in.
    const focusable = e.target.closest<HTMLElement>("[tabindex]");
    if (focusable) focusable.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.getSelection()?.collapse(at.node, at.offset);
    const scroller = scrollerOf(at.layer);
    if (scroller) scrollAtEdge(scroller, { x: e.clientX, y: e.clientY });
  };
  const extend = () => {
    const at = last && place(last.x, last.y);
    const selection = document.getSelection();
    if (!at || !selection?.anchorNode) return;
    if (selection.focusNode !== at.node || selection.focusOffset !== at.offset) selection.extend(at.node, at.offset);
  };
  const onMove = (e: MouseEvent) => {
    if (!from) return;
    if ((e.buttons & 1) === 0) return onUp();
    last = { x: e.clientX, y: e.clientY };
    extend();
  };
  // The page scrolling under a still pointer moves the end too.
  const onScroll = () => {
    if (from) extend();
  };
  const onUp = () => {
    from = last = null;
    cancelAnimationFrame(frame);
  };
  window.addEventListener("mousedown", onDown);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("mouseup", onUp, true);
  window.addEventListener("blur", onUp);
  return () => {
    onUp();
    window.removeEventListener("mousedown", onDown);
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("mouseup", onUp, true);
    window.removeEventListener("blur", onUp);
  };
}

/** A press that moved further than this was a drag. */
const PRESS_SLOP = 4;

/**
 * The words lie above the marks, so that a marked sentence can still be selected; a plain click on them is
 * then the mark's (52.0). Presses the mark or finding under the point, the one drawn last.
 */
export function clickMarkUnder(clip: Element, down: { x: number; y: number } | null, e: { clientX: number; clientY: number; detail: number }): void {
  if (e.detail !== 1 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > PRESS_SLOP) return;
  if (document.getSelection()?.isCollapsed === false) return;
  const hits = Array.from(clip.querySelectorAll<HTMLElement>(".pdf-mark, .pdf-finding")).filter((el) => {
    const r = el.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  });
  hits[hits.length - 1]?.click();
}
