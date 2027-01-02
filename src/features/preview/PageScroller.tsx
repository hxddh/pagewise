import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildScaleKey, measurePages, prerenderPageInIdle } from "../../lib/pdf";
import type { LoadedDocument, PreviewQuality } from "../../lib/types";
import { wheelZoomFactor, type ZoomMode } from "../../lib/zoom";
import { observeSettled, paneTiming, panesSliding } from "../../lib/pane-slide";
import { PageSlot } from "./PageSlot";
import type { PageMarginBox } from "./PageGutter";
import {
  askedPortrait,
  READING_LINE,
  contentWidth,
  fitPageScale,
  fitWidthReference,
  fitWidthScale,
  marginStripWidth,
  FRAME_PADDING,
  layoutPages,
  offsetForPage,
  offsetForPageRect,
  pageRoom,
  scrollLeftForBox,
  currentPageAtScroll,
  readingPoint,
  type ReadingPoint,
  PAGE_GAP,
  scrollShiftForRelayout,
  scrollShiftForScale,
  twoPageScale,
  sheetRange,
  visibleRange,
  wideFit,
  type PageLayout,
  type PageSize,
} from "./page-layout";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
/** Below this, a scroll is treated as reading rather than seeking. */
const HURRY_PX_PER_TICK = 240;
const HURRY_IDLE_MS = 160;
/** Pages kept mounted for a selection that runs over them. */
const MAX_SELECTED_PAGES = 12;
/** Pages measured either side of the mounted window, so the layout runs ahead. */
const MEASURE_MARGIN = 8;

/** How long a scroll waits for the pages to be laid out: two seconds. */
const SETTLE_FRAMES = 120;

export interface SubPageScrollTarget {
  page: number;
  topFraction: number;
  heightFraction: number;
  /** Across the page, where what is shown is narrower than it. */
  leftFraction?: number;
  widthFraction?: number;
  nonce: number;
  /** Restore exact viewport top offset (`topFraction`) instead of comfort-band framing. */
  exact?: boolean;
}

interface PageScrollerProps {
  doc: LoadedDocument;
  /** 1-based page the rest of the app believes is current. */
  page: number;
  onPageChange: (page: number) => void;
  zoom: ZoomMode;
  quality: PreviewQuality;
  /** What stands at the reading line, at most once a frame; `own` when this component moved the view. */
  onRead?: (point: ReadingPoint, scrollTop: number, own: boolean) => void;
  /** Report the effective numeric scale so keyboard zoom steps stay monotonic, and whether a page fitted to the width fills the view. */
  onScaleResolved?: (scale: number, fillsView?: boolean) => void;
  /** Trackpad pinch-to-zoom handler (`wheel` with `ctrlKey`/`metaKey`). */
  onPinchZoom?: (nextScale: number, settled?: boolean) => void;
  /** Sub-page target box to scroll smoothly into the comfortable reading band. */
  scrollTarget?: SubPageScrollTarget | null;
  /** True while the panel is closed: a page's strip holds cards where there is room for them (52.0). */
  marginColumn?: boolean;
  /** An answer is up that would stand beside the page: fit-width leaves room for it (59.0). */
  asking?: boolean;
  /** Rendered inside each page, positioned against that page. */
  renderOverlays?: (page: number, state: { textLayerActive: boolean }) => React.ReactNode;
  /**
   * Rendered in the page's outer margin, beside the page box.
   *
   * A sibling of the page rather than a child: a page clips its own overlays
   * (`.pdf-page-slot` is `overflow: hidden`, so a mark can never draw over the
   * neighbouring page), and the margin is by definition outside that box. The
   * box is handed over already computed, so the gutter draws where the layout
   * says the page is instead of working out a second position.
   */
  renderGutter?: (page: number, box: PageMarginBox) => React.ReactNode;
  containerRef?: (node: HTMLDivElement | null) => void;
}

/**
 * The document as one scrolling surface.
 *
 * PageWise used to draw one page and flip. Every mainstream reader scrolls, and
 * the flip model broke the things reading is made of: a paragraph across a page
 * break, two facing numbers, a scan for the figure you half remember. Pages are
 * virtualized — only those on screen and their neighbours are mounted — because
 * a thousand-page document cannot hold a thousand canvases.
 */
function seedInitialSizes(
  doc: LoadedDocument,
  pageCount: number,
): { sizes: Array<PageSize | undefined>; seeded: number[] } {
  const sizes: Array<PageSize | undefined> = [];
  const seeded: number[] = [];
  for (const entry of doc.initialPageSizes ?? []) {
    if (
      entry.page >= 1 &&
      entry.page <= pageCount &&
      entry.size.width > 0 &&
      entry.size.height > 0
    ) {
      sizes[entry.page - 1] = entry.size;
      seeded.push(entry.page);
    }
  }
  return { sizes, seeded };
}

const isWholeView = (zoom: ZoomMode) => zoom === "fit-page" || zoom === "two-page";

export function PageScroller({
  doc,
  page,
  onPageChange,
  zoom,
  quality,
  onRead,
  onScaleResolved,
  onPinchZoom,
  scrollTarget = null,
  marginColumn = false,
  asking = false,
  renderOverlays,
  renderGutter,
  containerRef,
}: PageScrollerProps) {
  const pageCount = doc.kind === "pdf" ? Math.max(1, doc.totalPages) : 1;
  const [sizes, setSizes] = useState<Array<PageSize | undefined>>(
    () => seedInitialSizes(doc, pageCount).sizes,
  );
  const [containerWidth, setContainerWidth] = useState(0);
  // Where the view was last seen, and in which layout.
  const [view, setView] = useState<{ top: number; layout: PageLayout | null }>({ top: 0, layout: null });
  const [viewportHeight, setViewportHeight] = useState(0);
  const [hurried, setHurried] = useState(false);
  const [pinching, setPinching] = useState(false);
  // A pane beside the page is on its way (58.0): the page goes along in the picture it has, and is drawn anew once.
  const [gliding, setGliding] = useState(false);
  // The pages a selection runs over, kept mounted however far the reader scrolls: its words are there.
  const [selected, setSelected] = useState<{ from: number; to: number } | null>(null);

  const nodeRef = useRef<HTMLDivElement | null>(null);
  // Set while this component is scrolling itself to a page, so the scroll it
  // causes is not read back as the reader having navigated.
  const selfScrollRef = useRef(false);
  const lastScrollRef = useRef(0);
  // Where the view should stand (58.0). A shorter column is held at its end by the browser before the effects below
  // run, and the line there is not the reader's: this one is kept until they scroll, and is gone back to.
  const heldRef = useRef({ top: 0, shown: 0 });
  const glideRef = useRef<Animation | null>(null);
  const scrollDirRef = useRef<1 | -1>(1);
  const hurryTimerRef = useRef<number | undefined>(undefined);
  const pinchTimerRef = useRef<number | undefined>(undefined);
  const rafRef = useRef<number | undefined>(undefined);
  // Pages asked for, and pages whose answer came back. A window abandoned
  // mid-flight has to leave its unanswered pages askable again, or scrolling
  // quickly past them would strand them at the fallback size forever.
  const initialSeed = seedInitialSizes(doc, pageCount).seeded;
  const requestedRef = useRef<Set<number>>(new Set(initialSeed));
  const measuredRef = useRef<Set<number>>(new Set(initialSeed));

  // Re-seeded per document, not per `doc` object: the app hands down a new one
  // whenever any of its fields changes, and re-seeding would throw away every
  // page measured since. `doc.stamp`: a hot-reloaded recompile can change page
  // geometry, not the count (30.1).
  const reseedSizes = useEffectEvent(() => {
    const { sizes: seededSizes, seeded } = seedInitialSizes(doc, pageCount);
    requestedRef.current = new Set(seeded);
    measuredRef.current = new Set(seeded);
    setSizes(seededSizes);
  });
  useEffect(() => {
    reseedSizes();
  }, [doc.path, doc.stamp, pageCount]);

  // Fit-width fits page 1, or the widest page when the parse measured them all
  // (39.0): a landscape page met mid-document no longer rezooms every page
  // around the reader. Measuring every page up front to know the widest costs
  // an unbounded chain of `getPage` on every open, for pages most readers never
  // reach; a page wider than the window is fitted on its own (`layoutPages`, 54.0).
  const allMeasured = (doc.initialPageSizes?.length ?? 0) >= pageCount;
  // Two facing pages (48.0). A one-page document has nothing to stand beside.
  const paired = zoom === "two-page" && pageCount > 1;
  const scale = useMemo(() => {
    if (typeof zoom === "number") return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    if (containerWidth <= 0) return 1;
    if (zoom === "fit-page") {
      return fitPageScale(sizes, containerWidth, viewportHeight, undefined, page);
    }
    if (paired) {
      return twoPageScale(sizes, containerWidth, viewportHeight, undefined, allMeasured);
    }
    return fitWidthScale(sizes, containerWidth, undefined, allMeasured, viewportHeight);
  }, [zoom, sizes, containerWidth, viewportHeight, page, allMeasured, paired]);

  const room = pageRoom(zoom, containerWidth);
  // The height landscape pages are fitted to, where the width is (57.0).
  const fitHeight = zoom === "fit-width" ? viewportHeight : 0;
  const portrait = asking ? askedPortrait(containerWidth) : Infinity;
  const layout = useMemo(
    () => layoutPages(sizes, pageCount, scale, PAGE_GAP, paired, room, fitHeight > 0 ? wideFit(fitWidthReference(sizes, allMeasured), fitHeight, PAGE_GAP, portrait) : null),
    [sizes, pageCount, scale, paired, room, fitHeight, portrait, allMeasured],
  );
  // Pages of another size put another page there: drawn by the old number, the one being read was taken down and
  // drawn again (58.0).
  const scrollTop = view.layout && view.layout !== layout ? view.top + scrollShiftForScale(view.layout, layout, view.top, 0, page) : view.top;
  /** What the view was last fitted by. */
  const relayoutRef = useRef({ layout, scale, page, zoom, room, fitHeight, asking });
  /** Where the reader was as the page gave way to an answer (59.0), and where that left them. */
  const askedAtRef = useRef<{ total: number; top: number; stands: number } | null>(null);
  // What the header names and a zoom step or a pinch starts from: the page being read.
  const pageScale = layout.scales[page - 1] ?? scale;

  // The scale the gesture has asked for so far; read only while pinching —
  // otherwise the settled `scale` is the base.
  const latestPinchScaleRef = useRef(scale);
  const pinchAnchorRef = useRef<{ x: number; y: number; page?: number } | null>(null);

  // A slide fitted to the width fills the view as "Fit page" does: a screen is a page there too.
  const pageHeight = layout.heights[page - 1] ?? 0;
  const fillsView = zoom === "fit-width" && pageHeight * 2 > viewportHeight && pageHeight + 2 * PAGE_GAP <= viewportHeight + 1;
  useEffect(() => {
    onScaleResolved?.(pageScale, fillsView);
  }, [pageScale, fillsView, onScaleResolved]);

  const { first: visFirst, last: visLast } = visibleRange(layout, scrollTop, viewportHeight, 0);
  const { first, last } = visibleRange(layout, scrollTop, viewportHeight, paired ? 2 : 1);

  // What a pre-render armed now would draw. Read when the effect below arms,
  // not a dependency of it: that effect re-arms only when the visible page
  // window moves during reading scroll, never on a panel resize
  // (`containerWidth`) or the scroll offset itself.
  const prerenderSpec = useEffectEvent((target: number) => {
    if (scrollTop <= 0 || containerWidth <= 0) return null;
    const own = layout.scales[target - 1] ?? scale;
    return { scale: own, quality, scaleKey: buildScaleKey(zoom, containerWidth, own, 2 * FRAME_PADDING) };
  });

  // Speculative directional pre-rasterization after steady user scrolling so
  // reading scroll hits warm ImageBitmaps without competing with open/resize/chat (29.0).
  useEffect(() => {
    if (doc.kind !== "pdf" || hurried || pinching || gliding || pageCount <= 1) {
      return;
    }
    const nextTarget = scrollDirRef.current >= 0 ? last + 1 : first - 1;
    if (nextTarget < 1 || nextTarget > pageCount) return;
    const spec = prerenderSpec(nextTarget);
    if (!spec) return;
    let cancelled = false;
    let idleId = 0;
    const run = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.querySelector(".markdown-stream-caret")) return;
      prerenderPageInIdle(doc.path, nextTarget, spec.scale, spec.quality, spec.scaleKey, () => cancelled);
    };
    const settleTimer = setTimeout(() => {
      if (cancelled) return;
      if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(run);
      } else {
        run();
      }
    }, 650);
    return () => {
      cancelled = true;
      clearTimeout(settleTimer);
      if (idleId && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [doc.kind, doc.path, pageCount, first, last, hurried, pinching, gliding]);

  // Measure the window the reader is in, and a margin either side. Measuring
  // the whole document on open is a background chain with no ceiling; the
  // layout already stands unmeasured pages in at the first known size, so
  // measuring as the reader arrives is the same picture at a bounded cost.
  useEffect(() => {
    let cancelled = false;
    const from = Math.max(1, first - MEASURE_MARGIN);
    const to = Math.min(pageCount, last + MEASURE_MARGIN);
    const wanted: number[] = [];
    // Page 1 leads: every page not yet measured is laid out at its size.
    if (!requestedRef.current.has(1)) wanted.push(1);
    for (let p = from; p <= to; p++) {
      if (!requestedRef.current.has(p)) wanted.push(p);
    }
    if (wanted.length === 0) return;
    for (const p of wanted) requestedRef.current.add(p);

    void measurePages(
      doc.path,
      wanted,
      (measured) => {
        if (cancelled) return;
        for (const m of measured) measuredRef.current.add(m.page);
        setSizes((prev) => {
          const next = prev.slice();
          for (const m of measured) next[m.page - 1] = m.size;
          return next;
        });
      },
      () => cancelled,
    );

    return () => {
      cancelled = true;
      for (const p of wanted) {
        if (!measuredRef.current.has(p)) requestedRef.current.delete(p);
      }
    };
  }, [doc.path, doc.stamp, pageCount, first, last]);

  const readLayout = useCallback(() => {
    const node = nodeRef.current;
    if (!node) return;
    setContainerWidth(node.clientWidth);
    setViewportHeight(node.clientHeight);
    setGliding(panesSliding());
  }, []);

  /** Where the view should stand: where it does, unless only the end of a shorter column put it there. */
  const standsAt = useCallback((node: HTMLElement) => {
    const now = node.scrollTop;
    const tail = node.lastElementChild as HTMLElement; // `scrollHeight` counts a page still gliding to its size
    const end = tail.offsetTop + tail.offsetHeight - node.clientHeight;
    const { top, shown } = heldRef.current;
    const same = Math.abs(now - shown) <= 1 || (end < shown && Math.abs(now - end) <= 1);
    heldRef.current = { top: same ? top : now, shown: now };
    return heldRef.current.top;
  }, []);

  const setScrollTop = useCallback((top: number) => {
    const { layout: now } = relayoutRef.current;
    setView((seen) => (seen.top === top && seen.layout === now ? seen : { top, layout: now }));
  }, []);

  /** Scrolls there. Not read back as the reader's: the flag goes with the next frame, after the event this causes. */
  const stand = useCallback((node: HTMLElement, top: number) => {
    const was = node.scrollTop;
    node.scrollTop = Math.max(0, top);
    heldRef.current = { top: Math.max(0, top), shown: node.scrollTop };
    setScrollTop(node.scrollTop);
    if (node.scrollTop === was) return;
    selfScrollRef.current = true;
    requestAnimationFrame(() => {
      selfScrollRef.current = false;
    });
  }, [setScrollTop]);

  const bind = useCallback(
    (node: HTMLDivElement | null) => {
      nodeRef.current = node;
      containerRef?.(node);
      if (!node) return;
      if (!panesSliding()) readLayout();
      const stop = observeSettled(node, readLayout);
      // React 19 calls this cleanup instead of re-invoking the ref with null,
      // so anything holding the node has to be told here or it keeps pointing
      // at a node that has left the document.
      return () => {
        stop();
        nodeRef.current = null;
        containerRef?.(null);
      };
    },
    [containerRef, readLayout],
  );

  const settlePinch = useEffectEvent(() => {
    setPinching(false);
    onPinchZoom?.(latestPinchScaleRef.current, true);
  });

  // Trackpad pinch, or a mouse wheel's notch (`wheel` with ctrl/meta). An Effect Event reads the latest
  // scale and handler (42.x: they were copied into refs during render, which
  // kept the compiler off this component).
  const onPinchWheel = useEffectEvent((e: WheelEvent, node: HTMLDivElement) => {
    if (!(e.ctrlKey || e.metaKey) || !onPinchZoom) return;
    e.preventDefault();
    const rect = node.getBoundingClientRect();
    const slot = e.target instanceof Element ? e.target.closest<HTMLElement>(".pdf-page-slot[data-page]") : null;
    pinchAnchorRef.current = {
      page: Number(slot?.dataset.page) || undefined,
      x: Math.max(0, Math.min(node.clientWidth, e.clientX - rect.left)),
      y: Math.max(0, Math.min(node.clientHeight, e.clientY - rect.top)),
    };
    const under = layout.scales[(pinchAnchorRef.current.page ?? page) - 1] ?? scale;
    const baseScale = pinching ? latestPinchScaleRef.current : under;
    const next = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, Math.round(baseScale * wheelZoomFactor(e) * 1000) / 1000),
    );
    latestPinchScaleRef.current = next;
    setPinching(true);
    onPinchZoom(next, false);
    window.clearTimeout(pinchTimerRef.current);
    pinchTimerRef.current = window.setTimeout(settlePinch, 120);
  });

  // Not passive: a pinch must `preventDefault` or the webview zooms the whole
  // page, and React's `onWheel` is passive. The scroller is always rendered,
  // so the node is there by the time this runs.
  useEffect(() => {
    const node = nodeRef.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => onPinchWheel(e, node);
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const onSelection = () => {
      const node = nodeRef.current;
      const sel = window.getSelection();
      if (!node || !sel || sel.isCollapsed || !sel.anchorNode || !node.contains(sel.anchorNode)) {
        setSelected(null);
        return;
      }
      const pageOf = (n: Node | null) =>
        Number((n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>(".pdf-page-slot[data-page]")?.dataset.page);
      const anchor = pageOf(sel.anchorNode);
      const focus = pageOf(sel.focusNode) || anchor;
      if (!anchor) return setSelected(null);
      const [from, to] = [Math.min(anchor, focus), Math.max(anchor, focus)];
      setSelected((prev) => (prev?.from === from && prev.to === to ? prev : { from, to }));
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, []);

  // Hold the reader's place when the column reflows under them.
  //
  // Pages are measured as the reader reaches them, so scrolling back up through
  // a stretch that was jumped over measures each page for the first time and
  // moves everything below it — including the paragraph being read. This runs
  // before the page-sync effect below so that effect sees the corrected scroll
  // and has nothing left to do.
  //
  // A scale change is anchored by ratio rather than by page top (20.0): the
  // panel opening, a landscape page being measured, a zoom. The reader
  // stays on the same page, the same fraction of the way down it, instead of
  // being thrown back to the page's top.
  // Set when a scale change re-anchored the reader: the page under them was
  // re-derived there, and the page-sync effect must not read the app's page
  // from before the change and jump back to its top.
  const scaleAnchoredRef = useRef(false);
  // Where the reader was as they went to a whole-page view, and where that one stands: a look at the page, and
  // back to the line (57.0). Forgotten once they scroll there or go anywhere.
  const leftAtRef = useRef<{ path: string; page: number; layout: typeof layout; top: number; left: number; stands: number } | null>(null);
  // The latest `onPageChange`, so the anchor effect can report a page that
  // changed under the reader without re-running on every parent render.
  const reportPageChange = useEffectEvent((next: number) => onPageChange(next));
  /** Beside a pane that slides, or for an answer, the page goes from the size and the place it was seen at to its new ones. */
  const glide = (node: HTMLElement, prev: typeof layout, was: number, always = false) => {
    const timing = always || panesSliding() ? paneTiming() : null;
    const column = node.querySelector<HTMLElement>(".pdf-scroller-column");
    if (!timing || !column) return;
    const seen = glideRef.current?.playState === "running" ? new DOMMatrix(getComputedStyle(column).transform) : { a: 1, f: 0 };
    glideRef.current?.cancel();
    const i = page - 1;
    const from = (seen.a * (prev.widths[i] ?? 1)) / (layout.widths[i] ?? 1);
    const by = seen.a * ((prev.tops[i] ?? 0) - was) + seen.f - from * ((layout.tops[i] ?? 0) - node.scrollTop);
    if (Math.abs(from - 1) < 0.001 && Math.abs(by) < 1) return;
    column.style.transformOrigin = `50% ${node.scrollTop}px`;
    glideRef.current = column.animate([{ transform: `translateY(${by}px) scale(${from})` }, { transform: "none" }], timing);
  };
  useLayoutEffect(() => {
    const node = nodeRef.current;
    const prev = relayoutRef.current;
    relayoutRef.current = { layout, scale, page, zoom, room, fitHeight, asking };
    const forAnswer = prev.asking !== asking && prev.zoom === zoom && prev.room === room;
    if (!node) return;
    const at = standsAt(node);
    const prevContentW = contentWidth(prev.layout, node.clientWidth);
    const nextContentW = contentWidth(layout, node.clientWidth);
    // A whole-page view shows whole pages (53.0): chosen from the middle of a page it stood across two, and a
    // step onto a page of another size left the view where it was. It starts at the page the reader is on.
    const whole = isWholeView(zoom);
    if (leftAtRef.current?.path !== doc.path || leftAtRef.current.page !== page) leftAtRef.current = null;
    const steppedTo =
      prev.scale !== scale &&
      prev.zoom === zoom &&
      prev.page !== page &&
      currentPageAtScroll(prev.layout, at, node.clientHeight, page) !== page;
    if (whole && (prev.zoom !== zoom || steppedTo)) {
      const left = node.scrollLeft;
      stand(node, offsetForPage(layout, page));
      node.scrollLeft = Math.round((nextContentW - node.clientWidth) / 2);
      if (!isWholeView(prev.zoom)) leftAtRef.current = { path: doc.path, page, layout: prev.layout, top: at, left, stands: node.scrollTop };
      else if (leftAtRef.current) leftAtRef.current.stands = node.scrollTop;
      return;
    }
    // Pages fitted on their own change scale with the window, and on leaving fit-width, when the column's need not.
    const refitted = prev.layout !== layout && (prev.room !== room || prev.fitHeight !== fitHeight || prev.asking !== asking);
    if (prev.scale !== scale || refitted || (leftAtRef.current && !whole)) {
      const pointer = pinchAnchorRef.current;
      pinchAnchorRef.current = null;
      const back = leftAtRef.current;
      if (back && !whole) {
        leftAtRef.current = null;
        if (!pointer) {
          const grown = (layout.widths[page - 1] ?? 1) / (back.layout.widths[page - 1] ?? 1);
          const off = back.left + node.clientWidth / 2 - contentWidth(back.layout, node.clientWidth) / 2;
          stand(node, back.top + scrollShiftForScale(back.layout, layout, back.top, 0));
          node.scrollLeft = Math.round((nextContentW - node.clientWidth) / 2 + off * grown);
          // As below: the page the app names is from before.
          const seen = currentPageAtScroll(layout, node.scrollTop, node.clientHeight, page);
          if (seen !== page) {
            reportPageChange(seen);
            scaleAnchoredRef.current = true;
          }
          return;
        }
      }
      // For an answer, the line being read stands still, not the one at the window's top (59.0).
      const anchorY = pointer ? pointer.y : forAnswer ? node.clientHeight * READING_LINE : 0;
      // Of a pair, the page under the fingers, not the one the toolbar names (48.0).
      const held = pointer?.page ?? page;
      const shift = scrollShiftForScale(prev.layout, layout, at + anchorY, 0, held);

      let nextScrollLeft = node.scrollLeft;
      if (nextContentW > node.clientWidth || node.scrollLeft > 0) {
        const anchorX = pointer ? pointer.x : node.clientWidth / 2;
        // By the page held, not the whole width: the gaps beside it and the other pages do not grow with it (54.0).
        const i = held - 1;
        const grown = (layout.widths[i] ?? 1) / (prev.layout.widths[i] ?? 1);
        const off = node.scrollLeft + anchorX - prevContentW / 2 - (prev.layout.shifts[i] ?? 0);
        const x = nextContentW / 2 + (layout.shifts[i] ?? 0) + off * grown;
        nextScrollLeft = Math.max(
          0,
          Math.min(nextContentW - node.clientWidth, Math.round(x - anchorX)),
        );
      }

      // And it is put back exactly where it was, unless the reader has gone elsewhere since.
      const asked = askedAtRef.current;
      const same = forAnswer && !asking && asked && asked.total === layout.total && Math.abs(at - asked.stands) <= 1;
      stand(node, same ? asked.top : at + shift);
      askedAtRef.current = forAnswer && asking ? { total: prev.layout.total, top: at, stands: heldRef.current.top } : null;
      if (nextScrollLeft !== node.scrollLeft) node.scrollLeft = nextScrollLeft;
      glide(node, prev.layout, at, forAnswer);
      const next = currentPageAtScroll(layout, node.scrollTop, node.clientHeight, held);
      // In fit-page mode, a scale change triggered solely by stepping onto a different-sized page
      // must not bounce `page` right back to `prev.page` and oscillate across the boundary (40.0).
      const fitPageStepBounce =
        zoom === "fit-page" && prev.zoom === "fit-page" && prev.page !== page && next === prev.page;
      if (next !== page && !fitPageStepBounce) {
        reportPageChange(next);
        // The page under the reader changed with the scale; the app is about
        // to hear about it. This commit's `page` predates the change, so the
        // page-sync effect must not read it and jump back to that page's top.
        scaleAnchoredRef.current = true;
      } else if (fitPageStepBounce) {
        scaleAnchoredRef.current = true;
      }
      if (back) back.stands = node.scrollTop;
      return;
    }
    const shift = scrollShiftForRelayout(prev.layout, layout, at, node.clientHeight, page);
    // A wider page measured moves the middle every page is centred on; the view goes with it (54.0).
    const across = (nextContentW - prevContentW) / 2;
    // And at the end of the column there is room again, or less: a taller window, the panel over the ask bar.
    if (shift === 0 && across === 0 && Math.abs(node.scrollTop - at) < 1) return;
    stand(node, at + shift);
    if (across !== 0) node.scrollLeft += across;
    glide(node, prev.layout, at);
  }, [doc.path, layout, scale, page, zoom, room, fitHeight, containerWidth, viewportHeight, standsAt, stand]);

  const handledTargetNonceRef = useRef<number>(0);

  // Bring the view to a page the rest of the app navigated to (outline click,
  // a citation, the page box). Scrolling here must not echo back as a page
  // change, or the two would fight.
  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (scaleAnchoredRef.current) {
      // The scale change above has just re-derived the page under the reader;
      // this commit's `page` predates it.
      scaleAnchoredRef.current = false;
      return;
    }
    if (!node || layout.tops.length === 0) return;
    if (
      scrollTarget &&
      scrollTarget.page === page &&
      handledTargetNonceRef.current !== scrollTarget.nonce
    ) {
      // Sub-page target effect below owns this navigation's exact scroll position.
      return;
    }
    const current = currentPageAtScroll(layout, node.scrollTop, node.clientHeight, page);
    if (current === page) return;
    stand(node, offsetForPage(layout, page));
  }, [page, layout, scrollTarget, stand]);

  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!node || !scrollTarget || layout.tops.length === 0) return;
    if (handledTargetNonceRef.current === scrollTarget.nonce) return;
    if (scrollTarget.page < 1 || scrollTarget.page > layout.tops.length) return;
    // Not yet fitted to the width: the pages are about to change size under it (54.0).
    if (containerWidth <= 0 && node.clientWidth > 0) return;
    handledTargetNonceRef.current = scrollTarget.nonce;
    leftAtRef.current = null;
    let desired: number | null;
    if (scrollTarget.exact) {
      const idx = scrollTarget.page - 1;
      const maxScroll = Math.max(0, layout.total - node.clientHeight);
      const clampedTop = Math.min(1, Math.max(-1, scrollTarget.topFraction));
      desired = Math.min(
        maxScroll,
        Math.max(0, Math.round((layout.tops[idx] ?? 0) + clampedTop * (layout.heights[idx] ?? 0))),
      );
    } else {
      // The ask bar and its answer lie over the foot of the view (54.0): a passage under them is not in view.
      const covered = parseFloat(getComputedStyle(node).getPropertyValue("--margin-ask-clearance")) || 0;
      desired = offsetForPageRect(
        layout,
        scrollTarget.page,
        scrollTarget.topFraction,
        scrollTarget.heightFraction,
        node.clientHeight - covered,
        node.scrollTop,
      );
    }
    if (desired !== null) {
      selfScrollRef.current = true;
      const target = desired;
      heldRef.current = { top: target, shown: target };
      node.scrollTop = target;
      setScrollTop(target);
      // WebKit on a Mac lays the pages out up to half a second after this commit, and holds a scroll to the height
      // they had before: a document reopened far down stood pages above its line (54.0). Again until it has.
      const settle = (frames: number) =>
        requestAnimationFrame(() => {
          const same = handledTargetNonceRef.current === scrollTarget.nonce && relayoutRef.current.layout === layout;
          if (same && Math.abs(node.scrollTop - target) > 1) {
            node.scrollTop = target;
            setScrollTop(target);
            if (frames > 0 && node.scrollTop < target - 1) {
              settle(frames - 1);
              return;
            }
          }
          selfScrollRef.current = false;
        });
      settle(SETTLE_FRAMES);
    }
    if (scrollTarget.leftFraction === undefined) return;
    const i = scrollTarget.page - 1;
    const width = layout.widths[i] ?? 0;
    const content = contentWidth(layout, node.clientWidth);
    if (content <= node.clientWidth) return;
    const left = content / 2 + (layout.shifts[i] ?? 0) - width / 2 + scrollTarget.leftFraction * width;
    const across = scrollLeftForBox(left, (scrollTarget.widthFraction ?? 0) * width, node.clientWidth, node.scrollLeft);
    if (across !== null) node.scrollLeft = across;
  }, [scrollTarget, layout, containerWidth, setScrollTop]);

  const reportRead = useEffectEvent(() => {
    if (viewportHeight > 0) onRead?.(readingPoint(layout, scrollTop, viewportHeight, page), scrollTop, selfScrollRef.current);
  });
  useEffect(() => reportRead(), [layout, scrollTop, viewportHeight, page]);

  const onScroll = useCallback(() => {
    const node = nodeRef.current;
    if (!node) return;
    const top = node.scrollTop;
    standsAt(node);
    // A scroll fires far more often than a frame is drawn, and this state
    // decides which pages are mounted — one commit per frame is the most that
    // can show. Everything below is cheap enough to run per event.
    if (rafRef.current === undefined) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = undefined;
        const current = nodeRef.current;
        if (current) setScrollTop(current.scrollTop);
      });
    }

    const delta = top - lastScrollRef.current;
    if (delta !== 0) scrollDirRef.current = delta > 0 ? 1 : -1;
    const jump = Math.abs(delta);
    lastScrollRef.current = top;
    if (jump > HURRY_PX_PER_TICK) {
      setHurried(true);
      window.clearTimeout(hurryTimerRef.current);
      hurryTimerRef.current = window.setTimeout(() => setHurried(false), HURRY_IDLE_MS);
    } else if (hurried && jump > 24) {
      window.clearTimeout(hurryTimerRef.current);
      hurryTimerRef.current = window.setTimeout(() => setHurried(false), HURRY_IDLE_MS);
    }

    if (selfScrollRef.current) return;
    if (leftAtRef.current && Math.abs(top - leftAtRef.current.stands) > 2) leftAtRef.current = null;
    const next = currentPageAtScroll(layout, top, node.clientHeight, page);
    if (next !== page) onPageChange(next);
  }, [layout, onPageChange, hurried, page, standsAt, setScrollTop]);

  useEffect(
    () => () => {
      window.clearTimeout(hurryTimerRef.current);
      window.clearTimeout(pinchTimerRef.current);
      if (rafRef.current !== undefined) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const mountedPages: number[] = [];
  // The far end is let go past this many: a selection over a whole book must not hold the book.
  const heldTo = selected ? Math.min(selected.to, selected.from + MAX_SELECTED_PAGES - 1, pageCount) : 0;
  for (let p = selected?.from ?? 1; p <= heldTo && p < first; p++) mountedPages.push(p);
  for (let p = first; p <= last; p++) mountedPages.push(p);
  for (let p = Math.max(selected?.from ?? 1, last + 1); p <= heldTo; p++) mountedPages.push(p);

  const sheets = sheetRange({ first, last }, pageCount);
  const columnWidth = contentWidth(layout, 0) - 2 * FRAME_PADDING;
  const slots: React.ReactNode[] = [];
  const gutters: React.ReactNode[] = [];
  for (const p of mountedPages) {
    const i = p - 1;
    slots.push(
      <PageSlot
        key={`${doc.path}:${p}`}
        doc={doc}
        page={p}
        top={layout.tops[i] ?? 0}
        shift={layout.shifts[i] ?? 0}
        width={layout.widths[i] ?? 0}
        height={layout.heights[i] ?? 0}
        scale={layout.scales[i] ?? scale}
        quality={quality}
        hurried={hurried}
        pinching={pinching || gliding}
        isVisible={p >= visFirst && p <= visLast}
        containerWidth={containerWidth}
        reservedWidth={2 * FRAME_PADDING}
        zoom={zoom}
        renderOverlays={renderOverlays}
      />,
    );
    if (renderGutter) {
      // The same numbers the slot above was placed with: the page is centred
      // in the scroller's content box, so its outer edge is half the column
      // plus half the page.
      gutters.push(
        <div key={`gutter-${p}`} className="page-gutter-slot">
          {renderGutter(p, {
            top: layout.tops[i] ?? 0,
            // A left-hand page keeps its marks in the outer margin too (48.0).
            left:
              (layout.shifts[i] ?? 0) < 0
                ? `calc(50% + ${Math.round(layout.shifts[i]! - (layout.widths[i] ?? 0) / 2 - FRAME_PADDING)}px)`
                : `calc(50% + ${Math.round((layout.shifts[i] ?? 0) + (layout.widths[i] ?? 0) / 2)}px)`,
            height: layout.heights[i] ?? 0,
            width: marginStripWidth(containerWidth, layout.widths[i] ?? 0, marginColumn),
          })}
        </div>,
      );
    }
  }

  return (
    <div
      ref={bind}
      className="pdf-scroller preview-focusable"
      data-gliding={(gliding && typeof zoom !== "number") || undefined}
      onScroll={onScroll}
      tabIndex={0}
      role="document"
      aria-label={doc.name}
    >
      <div className="pdf-scroller-column" style={{ height: layout.total, minWidth: columnWidth }}>
        <Sheets layout={layout} first={sheets.first} last={sheets.last} />
        {slots}
        {gutters}
      </div>
      {/* Room after the last page for what floats over the bottom of the
          canvas — the margin's ask bar and its answer (45.0) — so any line,
          the last one included, can be scrolled out from under it. */}
      <div className="pdf-scroller-tail" aria-hidden />
    </div>
  );
}

/** The paper of the pages around, with nothing on it yet: the compositor scrolls on before a page is made, and showed the bare desk (61.0). */
const Sheets = memo(function Sheets({ layout, first, last }: { layout: PageLayout; first: number; last: number }) {
  const sheets: React.ReactNode[] = [];
  for (let i = first - 1; i < last; i++) {
    const shift = layout.shifts[i] ?? 0;
    sheets.push(
      <div
        key={i}
        className="pdf-sheet"
        aria-hidden
        style={{ top: layout.tops[i] ?? 0, width: layout.widths[i] ?? 0, height: layout.heights[i] ?? 0, left: shift ? `calc(50% + ${shift}px)` : undefined }}
      />,
    );
  }
  return sheets;
});
