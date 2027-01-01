import { useEffect, useState, type RefObject } from "react";
import { lettersBox } from "../../lib/letter-places";
import { joinedLines } from "../../lib/quote-rect";
import { joinWords } from "../../lib/ocr/ocr-result";
import { drawSelectionBands } from "./selection-bands";
import { watchWordDrags } from "./word-drag";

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

// The selected words in the text layers, node by node (v31.2): a range's own client rects also hold every element
// wholly inside it (the next page's canvas, mark layers, page numbers), so a mark covered the whole next page.
function textPieces(range: Range, within?: Element): Array<{ text: string; rects: DOMRect[] }> {
  if (typeof document === "undefined" || !document.createTreeWalker) return [];
  const root = within ?? range.commonAncestorContainer;
  const walker = document.createTreeWalker(root.nodeType === Node.TEXT_NODE ? root.parentNode! : root, NodeFilter.SHOW_TEXT);
  const out: Array<{ text: string; rects: DOMRect[] }> = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!range.intersectsNode(n) || !n.parentElement?.closest(".pdf-text-layer")) continue;
    const r = document.createRange();
    r.selectNodeContents(n);
    if (n === range.startContainer) r.setStart(n, range.startOffset);
    if (n === range.endContainer) r.setEnd(n, range.endOffset);
    const letters = lettersBox(r);
    out.push({ text: r.toString(), rects: letters ? [letters] : Array.from(r.getClientRects()) });
  }
  return out;
}

/** The words of `pieces`, a space where one line ends and the next begins. */
function piecesText(pieces: ReturnType<typeof textPieces>): string {
  let out = "";
  pieces.forEach((p, i) => {
    const last = pieces[i - 1]?.rects ?? [];
    const [prev, cur] = [last[last.length - 1], p.rects[0]];
    out += (prev && cur && Math.abs(cur.top - prev.top) > prev.height / 2 ? " " : "") + p.text;
  });
  return out.replace(/\s+/g, " ").trim();
}

function sliceTextForSlot(range: Range, slot: HTMLElement): string {
  try {
    return piecesText(textPieces(range, slot));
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
  const own = "intersectsNode" in range ? wordRects(range as Range) : [];
  const rects = own.length > 0 ? own : perLine(Array.from(range.getClientRects()));
  return rects.length > 0 ? rects : [{ left: fallback.left, top: fallback.top, width: fallback.width, height: fallback.height }];
}

/** The same of the selected words alone, or of those of one page's text layer. */
export const wordRects = (range: Range, within?: Element) => perLine(textPieces(range, within).flatMap((p) => p.rects));

function perLine(all: readonly DOMRect[]): AskSelection["rects"] {
  const boxes = all
    .filter((r) => r.width > MIN_LINE_RECT && r.height > MIN_LINE_RECT)
    .map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height }));
  // One a line (56.0), and counted then: a justified page has more words than that.
  return joinedLines(boxes)
    .slice(0, MAX_LINE_RECTS)
    .map((r) => ({ left: r.x, top: r.y, width: r.width, height: r.height }));
}

/** Across a page break, each page's part with a space between: not "page 1.Section 2" run together (v31.2). None in Chinese (56.0). */
export const selectionText = (text: string, pages: readonly PageSelectionSlice[]) =>
  pages.filter((p) => p.text).length > 1 ? pages.reduce((out, p) => (p.text ? joinWords(out, p.text) : out), "") : text;

/**
 * Track a non-empty text selection inside `containerRef` (the pages' scroll container): its trimmed
 * text and viewport position, for the floating "ask about this" actions, and a clear function.
 */
export function useAskSelection<T extends HTMLElement>(
  containerRef: RefObject<T | null>,
): [AskSelection | null, () => void] {
  const [sel, setSel] = useState<AskSelection | null>(null);

  useEffect(() => watchWordDrags(() => containerRef.current), [containerRef]);

  useEffect(() => {
    let hasActiveSel = false;
    let dragging = false;
    const setSelection = (next: AskSelection | null) => {
      hasActiveSel = next !== null;
      setSel(next);
    };
    const update = () => {
      drawSelectionBands(containerRef.current);
      // The bar waits for the release: beside a moving end it covered the words being chosen (52.0).
      if (dragging) return setSelection(null);
      const s = window.getSelection();
      const container = containerRef.current;
      if (!s || s.isCollapsed || !container) return setSelection(null);
      const { anchorNode, focusNode } = s;
      if (!anchorNode || !focusNode || !container.contains(anchorNode) || !container.contains(focusNode)) return setSelection(null);
      const text = s.toString().replace(/\s+/g, " ").trim();
      if (text.length < 2) return setSelection(null);
      // A rectangle means something only against its own page: the page comes from the selection, not "current".
      const slot = slotOf(anchorNode);
      if (!slot) return setSelection(null);
      const pageAttr = Number(slot.dataset.page);
      if (!Number.isInteger(pageAttr) || pageAttr < 1) return setSelection(null);
      const slotBox = slot.getBoundingClientRect();
      const range = s.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return setSelection(null);
      const allRects = lineRects(range, rect);
      const mountedSlots = Array.from(container.querySelectorAll<HTMLElement>(".pdf-page-slot[data-page]")).map(
        (el) => ({
          el,
          page: Number(el.dataset.page),
          box: el.getBoundingClientRect(),
        }),
      );
      const byPage = new Map<number, PageSelectionSlice>();
      for (const r of allRects) {
        const cy = r.top + r.height / 2;
        const cx = r.left + r.width / 2;
        // Two pages can stand side by side (48.0): of those at this height, the nearest across.
        const across = (b: DOMRect) => Math.max(b.left - cx, cx - b.right, 0);
        const owner = mountedSlots
          .filter((s) => cy >= s.box.top - 2 && cy <= s.box.bottom + 2)
          .sort((a, b) => across(a.box) - across(b.box))[0];
        const p = owner ? owner.page : pageAttr;
        if (!Number.isInteger(p) || p < 1) continue;
        let entry = byPage.get(p);
        if (!entry) {
          const b = owner ? owner.box : slotBox;
          entry = { page: p, pageBox: { left: b.left, top: b.top, width: b.width, height: b.height }, rects: [] };
          byPage.set(p, entry);
        }
        entry.rects.push(r);
      }
      const pages = [...byPage.values()].sort((a, b) => a.page - b.page);
      if (pages.length > 1) {
        for (const pSlice of pages) {
          const owner = mountedSlots.find((s) => s.page === pSlice.page)?.el;
          const sub = owner ? sliceTextForSlot(range, owner) : "";
          if (sub) pSlice.text = sub;
        }
      }
      // Document reading order: dragging upward from p.2 to p.1 starts on p.1, not p.2 (41.0).
      const primary = pages[0];
      const quote = selectionText(text, pages);
      setSelection({
        // Whole (55.0): what goes with a question is cut there, what is copied is not.
        text: quote,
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
    let pointerY = 0;
    let scrollRaf = 0;
    const stopAutoScroll = () => {
      if (dragging) onChange();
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
    const onScroll = () => {
      if (!hasActiveSel) {
        const s = window.getSelection();
        if (!s || s.isCollapsed || s.rangeCount === 0) return;
      }
      onChange();
    };
    // Scrolling does not fire selectionchange, and these are viewport
    // coordinates: while the preview flipped, a selection could not move once
    // made, so computing its position once was computing it forever. On a
    // scrolling surface the passage slides away and the buttons anchored to it
    // stay pinned to the window. Scroll events do not bubble, so this listens
    // in the capture phase to hear the preview's own container.
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onChange);
    return () => {
      stopAutoScroll();
      cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", stopAutoScroll, true);
      window.removeEventListener("pointercancel", stopAutoScroll, true);
      window.removeEventListener("blur", stopAutoScroll);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onChange);
    };
  }, [containerRef]);

  return [sel, () => setSel(null)];
}
