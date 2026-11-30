import { useEffect, useState, type RefObject } from "react";

export interface PageSelectionSlice {
  page: number;
  pageBox: { left: number; top: number; width: number; height: number };
  rects: { left: number; top: number; width: number; height: number }[];
  /** Selected text belonging specifically to this page when spanning pages. */
  text?: string;
}

export interface AskSelection {
  text: string;
  /** Viewport px: horizontal center and top of the selection rect. */
  x: number;
  y: number;
  /** The selection's box in viewport px, for re-reading the region it covers. */
  rect: { left: number; top: number; width: number; height: number };
  /** One box per line of the selection, for drawing it. See `lineRects`. */
  rects: { left: number; top: number; width: number; height: number }[];
  /** 1-based page the selection is on. */
  page: number;
  /** That page's box in viewport px, which every rect is measured against. */
  pageBox: { left: number; top: number; width: number; height: number };
  /** Per-page slices when a selection spans multiple pages. */
  pages?: PageSelectionSlice[];
}

const MAX_QUOTE = 500;
type ClientRectLike = { left: number; top: number; width: number; height: number };

/** The page element a node sits in, or null when it is outside every page. */
function slotOf(node: Node | null): HTMLElement | null {
  const el = node instanceof Element ? node : (node?.parentElement ?? null);
  return el?.closest<HTMLElement>(".pdf-page-slot[data-page]") ?? null;
}

/** Ignore sub-pixel client rects — a collapsed run between two lines. */
const MIN_LINE_RECT = 1;
/** A selection wider than a page is a stray drag, not a passage. */
const MAX_LINE_RECTS = 200;
const AUTO_SCROLL_EDGE_PX = 36;
const AUTO_SCROLL_MAX_STEP_PX = 14;

function sliceTextForSlot(range: Range, slot: HTMLElement): string {
  try {
    if (typeof document === "undefined" || typeof range.compareBoundaryPoints !== "function") {
      return "";
    }
    const slotRange = document.createRange();
    slotRange.selectNodeContents(slot);
    if (range.compareBoundaryPoints(Range.START_TO_START, slotRange) > 0) {
      slotRange.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, slotRange) < 0) {
      slotRange.setEnd(range.endContainer, range.endOffset);
    }
    const raw = slotRange.toString().replace(/\s+/g, " ").trim();
    return raw.length > MAX_QUOTE ? `${raw.slice(0, MAX_QUOTE)}…` : raw;
  } catch {
    return "";
  }
}

/**
 * The selection line by line, rather than as one box: a three-line selection's bounding box
 * also covers the first line's left margin and the last line's right margin, a slab over the
 * paragraph. `getClientRects` has the per-line boxes the browser already computed.
 */
export function lineRects(range: Pick<Range, "getClientRects">, fallback: ClientRectLike): AskSelection["rects"] {
  const rects = Array.from(range.getClientRects())
    .filter((r) => r.width > MIN_LINE_RECT && r.height > MIN_LINE_RECT)
    .slice(0, MAX_LINE_RECTS)
    .map((r) => ({ left: r.left, top: r.top, width: r.width, height: r.height }));
  if (rects.length > 0) return rects;
  return [
    { left: fallback.left, top: fallback.top, width: fallback.width, height: fallback.height },
  ];
}

/** Across a page break, each page's part with a space between: not "page 1.Section 2" run together (v31.2). */
export const selectionText = (text: string, pages: readonly PageSelectionSlice[]) =>
  pages.filter((p) => p.text).length > 1 ? pages.map((p) => p.text).filter(Boolean).join(" ") : text;

/**
 * Track a non-empty text selection inside `containerRef` (the pages' scroll container): its trimmed
 * text and viewport position, for the floating "ask about this" actions, and a clear function.
 */
export function useAskSelection<T extends HTMLElement>(
  containerRef: RefObject<T | null>,
): [AskSelection | null, () => void] {
  const [sel, setSel] = useState<AskSelection | null>(null);

  useEffect(() => {
    const update = () => {
      const s = window.getSelection();
      const container = containerRef.current;
      if (!s || s.isCollapsed || !container) return setSel(null);
      const { anchorNode, focusNode } = s;
      if (
        !anchorNode ||
        !focusNode ||
        !container.contains(anchorNode) ||
        !container.contains(focusNode)
      ) {
        return setSel(null);
      }
      const text = s.toString().replace(/\s+/g, " ").trim();
      if (text.length < 2) return setSel(null);
      // With every page on one scrolling surface, a rectangle only means
      // something against the page it is on — so the page has to come out of
      // the selection rather than from whatever the app calls "current".
      const slot = slotOf(anchorNode);
      if (!slot) return setSel(null);
      const pageAttr = Number(slot.dataset.page);
      if (!Number.isInteger(pageAttr) || pageAttr < 1) return setSel(null);
      const slotBox = slot.getBoundingClientRect();
      const range = s.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return setSel(null);
      const allRects = lineRects(range, rect);
      const mountedSlots = Array.from(
        container.querySelectorAll<HTMLElement>(".pdf-page-slot[data-page]"),
      );
      const byPage = new Map<number, PageSelectionSlice>();
      for (const r of allRects) {
        const cy = r.top + r.height / 2;
        const owner =
          mountedSlots.find((el) => {
            const b = el.getBoundingClientRect();
            return cy >= b.top - 2 && cy <= b.bottom + 2;
          }) ?? slot;
        const p = Number(owner.dataset.page);
        if (!Number.isInteger(p) || p < 1) continue;
        let entry = byPage.get(p);
        if (!entry) {
          const b = owner.getBoundingClientRect();
          entry = {
            page: p,
            pageBox: { left: b.left, top: b.top, width: b.width, height: b.height },
            rects: [],
          };
          byPage.set(p, entry);
        }
        entry.rects.push(r);
      }
      const pages = [...byPage.values()].sort((a, b) => a.page - b.page);
      if (pages.length > 1) {
        for (const pSlice of pages) {
          const owner = mountedSlots.find((el) => Number(el.dataset.page) === pSlice.page);
          if (owner) {
            const sub = sliceTextForSlot(range, owner);
            if (sub) pSlice.text = sub;
          }
        }
      }
      const primary = pages.find((p) => p.page === pageAttr) ?? pages[0];
      const quote = selectionText(text, pages);
      setSel({
        text: quote.length > MAX_QUOTE ? `${quote.slice(0, MAX_QUOTE)}…` : quote,
        x: rect.left + rect.width / 2,
        y: rect.top,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        rects: primary ? primary.rects : allRects,
        page: primary ? primary.page : pageAttr,
        pageBox: primary
          ? primary.pageBox
          : {
              left: slotBox.left,
              top: slotBox.top,
              width: slotBox.width,
              height: slotBox.height,
            },
        pages: pages.length > 0 ? pages : undefined,
      });
    };
    // selectionchange fires rapidly during a drag; coalesce to one rAF.
    let raf = 0;
    const onChange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    let dragging = false;
    let pointerY = 0;
    let scrollRaf = 0;
    const stopAutoScroll = () => {
      dragging = false;
      if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
    };
    const tickAutoScroll = () => {
      scrollRaf = 0;
      const container = containerRef.current;
      if (!dragging || !container) return;
      const box = container.getBoundingClientRect();
      let delta = 0;
      if (pointerY < box.top + AUTO_SCROLL_EDGE_PX && pointerY >= box.top - 120) {
        const ratio = Math.min(1, (box.top + AUTO_SCROLL_EDGE_PX - pointerY) / AUTO_SCROLL_EDGE_PX);
        delta = -Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_STEP_PX));
      } else if (pointerY > box.bottom - AUTO_SCROLL_EDGE_PX && pointerY <= box.bottom + 120) {
        const ratio = Math.min(1, (pointerY - (box.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
        delta = Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_STEP_PX));
      }
      if (delta !== 0) {
        container.scrollTop += delta;
        scrollRaf = requestAnimationFrame(tickAutoScroll);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target || !containerRef.current?.contains(target)) return;
      if (!target.closest(".pdf-text-layer")) return;
      dragging = true;
      pointerY = e.clientY;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      pointerY = e.clientY;
      if (!scrollRaf) scrollRaf = requestAnimationFrame(tickAutoScroll);
    };

    document.addEventListener("selectionchange", onChange);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", stopAutoScroll, true);
    window.addEventListener("pointercancel", stopAutoScroll, true);
    window.addEventListener("blur", stopAutoScroll);
    // Scrolling does not fire selectionchange, and these are viewport
    // coordinates: while the preview flipped, a selection could not move once
    // made, so computing its position once was computing it forever. On a
    // scrolling surface the passage slides away and the buttons anchored to it
    // stay pinned to the window. Scroll events do not bubble, so this listens
    // in the capture phase to hear the preview's own container.
    window.addEventListener("scroll", onChange, true);
    window.addEventListener("resize", onChange);
    return () => {
      cancelAnimationFrame(raf);
      stopAutoScroll();
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stopAutoScroll, true);
      window.removeEventListener("pointercancel", stopAutoScroll, true);
      window.removeEventListener("blur", stopAutoScroll);
      window.removeEventListener("scroll", onChange, true);
      window.removeEventListener("resize", onChange);
    };
  }, [containerRef]);

  return [sel, () => setSel(null)];
}
