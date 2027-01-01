import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { clearPageBitmapCache } from "../../lib/pdf";
import { redoMarkChange, undoMarkChange } from "../../lib/mark-store";
import { loadPreferences } from "../../lib/preferences";
import { registerPreviewActions } from "../../lib/preview-actions";
import { isOverlayOpen, isTypingTarget, passesAskBox } from "../../lib/shortcut-guards";
import type { LoadedDocument, PreviewQuality } from "../../lib/types";
import { steppedPage } from "./page-layout";
import { isSameZoom, parseStoredZoom, stepZoom, type ZoomMode } from "../../lib/zoom";

/** The last zoom the reader chose anywhere: what a document opened for the first time starts at. */
const ZOOM_KEY = "pagewise.zoom";
/** Each document's own zoom (39.0), by content identity (path where there is none), newest last. */
const DOC_ZOOM_KEY = "pagewise.zoomByDocument";
const MAX_DOC_ZOOMS = 200;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

type DocZooms = Record<string, string | number>;

function readDocZooms(): DocZooms {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DOC_ZOOM_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as DocZooms) : {};
  } catch {
    return {};
  }
}

/** The key a document's zoom is kept under: the same identity its marks and record follow. */
export function zoomKeyFor(doc: Pick<LoadedDocument, "path" | "identity">): string {
  return doc.identity || doc.path;
}

/**
 * The zoom a document opens at (40.0): its own saved zoom (by identity, falling
 * back to path so a recompiled LaTeX PDF keeps its zoom), else fit-width.
 * New documents no longer inherit whatever zoom the previous document used.
 */
export function loadZoom(docKey?: string, fallbackPath?: string): ZoomMode {
  const zooms = readDocZooms();
  if (docKey) {
    const own = parseStoredZoom(zooms[docKey], MIN_ZOOM, MAX_ZOOM);
    if (own !== null) return own;
  }
  if (fallbackPath && fallbackPath !== docKey) {
    const byPath = parseStoredZoom(zooms[fallbackPath], MIN_ZOOM, MAX_ZOOM);
    if (byPath !== null) return byPath;
  }
  if (!docKey && !fallbackPath) {
    try {
      return parseStoredZoom(localStorage.getItem(ZOOM_KEY), MIN_ZOOM, MAX_ZOOM) ?? "fit-width";
    } catch {
      // Storage refused (private mode): the default.
    }
  }
  return "fit-width";
}

function saveZoom(docKey: string, next: ZoomMode, fallbackPath?: string): void {
  const value = typeof next === "number" ? String(next) : next;
  try {
    const zooms = readDocZooms();
    delete zooms[docKey];
    zooms[docKey] = value;
    if (fallbackPath && fallbackPath !== docKey) {
      delete zooms[fallbackPath];
      zooms[fallbackPath] = value;
    }
    const keys = Object.keys(zooms);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_DOC_ZOOMS))) delete zooms[old];
    localStorage.setItem(DOC_ZOOM_KEY, JSON.stringify(zooms));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

/** What an arrow key scrolls, as the browser does it. */
const LINE_PX = 40;
/** Controls that move by the arrow keys themselves. */
const OWN_ARROWS =
  '[role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"], [role="dialog"], [role="separator"], [role="slider"]';

const MAX_HISTORY = 32;
/** Places on a page closer than this part of its height are one. */
const SAME_PLACE = 0.02;

export interface ReaderPlace {
  page: number;
  topFraction: number;
}

interface UsePdfViewerOptions {
  doc: LoadedDocument;
  page: number;
  onPageChange: (page: number) => void;
  prefsRevision?: number;
  onToggleThumbs?: () => void;
  /** Region mode, for the palette (39.0). */
  onToggleRegion?: () => void;
  onRestorePlace?: (place: ReaderPlace) => void;
}

/**
 * Zoom, render quality and the keyboard, for a document that scrolls.
 *
 * Everything about drawing a page and deciding which page that is now lives in
 * `PageScroller` — this hook used to own a canvas, a page-turn animation and a
 * wheel gesture that flipped pages, none of which survive a scrolling document.
 * Paging by keyboard remains, because Page Up/Down and Home/End are how a
 * reader moves a screenful without touching the mouse.
 */
export function usePdfViewer({
  doc,
  page,
  onPageChange,
  prefsRevision = 0,
  onToggleThumbs,
  onToggleRegion,
  onRestorePlace,
}: UsePdfViewerOptions) {
  const docKey = zoomKeyFor(doc);
  const docKeyRef = useRef(docKey);
  const docPathRef = useRef(doc.path);
  // Track which document owns `zoomState` so switching documents renders immediately
  // at the incoming document's zoom instead of wasting a first render at the old one (40.0).
  const [zoomState, setZoomState] = useState<{ key: string; mode: ZoomMode }>(() => ({
    key: docKey,
    mode: loadZoom(docKey, doc.path),
  }));
  const zoom = zoomState.key === docKey ? zoomState.mode : loadZoom(docKey, doc.path);
  const [quality, setQuality] = useState<PreviewQuality>("crisp");
  const [historyState, setHistoryState] = useState({
    back: 0,
    forward: 0,
    backPage: 0,
    forwardPage: 0,
  });

  const resolvedScaleRef = useRef(1);
  const backStackRef = useRef<ReaderPlace[]>([]);
  const forwardStackRef = useRef<ReaderPlace[]>([]);
  const onToggleThumbsRef = useRef(onToggleThumbs);
  const onToggleRegionRef = useRef(onToggleRegion);
  const onRestorePlaceRef = useRef(onRestorePlace);
  const pageRef = useRef(page);
  const total = doc.kind === "pdf" ? doc.totalPages : 1;
  const totalRef = useRef(total);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // The latest values, for the stable callbacks below and the actions this
  // hook registers app-wide. Copied after each commit rather than while
  // rendering (42.x): a render-time ref write is a side effect the React
  // Compiler refuses, and it kept this hook — and `PreviewPane` with it — off
  // the compiler. A layout effect runs before any event can call them.
  useLayoutEffect(() => {
    docKeyRef.current = docKey;
    docPathRef.current = doc.path;
    onToggleThumbsRef.current = onToggleThumbs;
    onToggleRegionRef.current = onToggleRegion;
    onRestorePlaceRef.current = onRestorePlace;
    pageRef.current = page;
    totalRef.current = total;
  });

  useEffect(() => {
    // Crisp is the default and the only value sanitizePreferences returns (v47); a
    // store that cannot be read leaves it as it is.
    loadPreferences().then((p) => setQuality(p.previewQuality), () => {});
  }, [prefsRevision]);

  const zoomPathRef = useRef(doc.path);
  useEffect(() => {
    if (zoomPathRef.current === doc.path) return;
    zoomPathRef.current = doc.path;
    backStackRef.current = [];
    forwardStackRef.current = [];
    setHistoryState({ back: 0, forward: 0, backPage: 0, forwardPage: 0 });
  }, [doc.path]);
  useEffect(() => {
    if (zoomState.key === docKey) return;
    setZoomState({ key: docKey, mode: loadZoom(docKey, doc.path) });
  }, [docKey, doc.path, zoomState.key]);

  useEffect(() => {
    // Quality only affects rasterized bitmaps — drop those and re-render, but
    // keep the loaded pdf.js document and cached bytes.
    clearPageBitmapCache();
  }, [quality]);

  const bindScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node;
  }, []);

  const focusPreview = useCallback(() => {
    scrollerRef.current?.focus({ preventScroll: true });
  }, []);

  // The ring round the page is for a reader who came by Tab (53.0): the browser also draws it when the app
  // moves the focus there after any key, and it stood round the document after a palette or a page number.
  useEffect(() => {
    let tabbing = false;
    const onKey = (e: KeyboardEvent) => {
      tabbing = e.type === "keydown" && e.key === "Tab";
    };
    const onFocus = (e: FocusEvent) => {
      const node = scrollerRef.current;
      if (e.target !== node) node?.removeAttribute("data-tabbed");
      else if (tabbing) node?.setAttribute("data-tabbed", "");
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      document.removeEventListener("focusin", onFocus);
    };
  }, []);

  // The scale fit modes resolve to, as state too: the header shows it (39.0).
  const [resolvedScale, setResolvedScale] = useState(1);
  const [fillsView, setFillsView] = useState(false);
  const wholePages = zoom === "fit-page" || zoom === "two-page" || fillsView;
  const onScaleResolved = useCallback((scale: number, fills = false) => {
    setFillsView(fills);
    if (Number.isFinite(scale) && scale > 0) {
      resolvedScaleRef.current = scale;
      setResolvedScale(scale);
    }
  }, []);

  const persistZoom = useCallback((next: ZoomMode) => saveZoom(docKeyRef.current, next, docPathRef.current), []);

  const bumpZoom = useCallback(
    (next: ZoomMode | ((prev: ZoomMode) => ZoomMode)) => {
      setZoomState((prev) => {
        const key = docKeyRef.current;
        const current = prev.key === key ? prev.mode : loadZoom(key, docPathRef.current);
        const resolved = typeof next === "function" ? next(current) : next;
        if (prev.key === key && isSameZoom(current, resolved)) return prev;
        persistZoom(resolved);
        return { key, mode: resolved };
      });
    },
    [persistZoom],
  );

  const handlePinchZoom = useCallback(
    (next: number, settled = false) => {
      setZoomState((prev) => {
        const key = docKeyRef.current;
        const current = prev.key === key ? prev.mode : loadZoom(key, docPathRef.current);
        return prev.key === key && isSameZoom(current, next) ? prev : { key, mode: next };
      });
      if (settled) persistZoom(next);
    },
    [persistZoom],
  );

  const zoomIn = useCallback(() => {
    bumpZoom((prev) => stepZoom(prev, 1, resolvedScaleRef.current));
  }, [bumpZoom]);

  const zoomOut = useCallback(() => {
    bumpZoom((prev) => stepZoom(prev, -1, resolvedScaleRef.current));
  }, [bumpZoom]);

  // ⌘0 resets to fit-width, every time (39.0). It used to toggle between
  // fit-width and the last percentage, so pressing it twice undid itself.
  const resetZoom = useCallback(() => bumpZoom("fit-width"), [bumpZoom]);
  const fitPage = useCallback(() => bumpZoom("fit-page"), [bumpZoom]);

  // Smart zoom (double-click) goes between the two fits.
  const toggleFitPage = useCallback(() => {
    bumpZoom((prev) => (prev === "fit-page" ? "fit-width" : "fit-page"));
  }, [bumpZoom]);

  const syncHistoryState = useCallback(() => {
    const back = backStackRef.current;
    const forward = forwardStackRef.current;
    setHistoryState({
      back: back.length,
      forward: forward.length,
      backPage: back.length > 0 ? back[back.length - 1]!.page : 0,
      forwardPage: forward.length > 0 ? forward[forward.length - 1]!.page : 0,
    });
  }, []);

  const readCurrentPlace = useCallback((): ReaderPlace => {
    const curPage = pageRef.current;
    const scroller = scrollerRef.current;
    if (!scroller) return { page: curPage, topFraction: 0 };
    const slot = scroller.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${curPage}"]`);
    if (!slot || slot.offsetHeight <= 0) return { page: curPage, topFraction: 0 };
    const raw = (scroller.scrollTop - slot.offsetTop) / slot.offsetHeight;
    // Below 0 when the page before still shows above it, as in `useReadingPlace` (60.0): the counter is on the next
    // page before the reader's line is, and Back came to that page's top.
    const topFraction = Math.min(0.98, Math.max(-1, Number.isFinite(raw) ? raw : 0));
    return { page: curPage, topFraction };
  }, []);

  const recordJumpFromCurrent = useCallback(
    (targetPage: number, toPlace = false) => {
      const clamped = Math.min(totalRef.current, Math.max(1, targetPage));
      // A jump to a place counts within a page too (51.0): the way back is to where they were on it.
      if (clamped === pageRef.current && !toPlace) return;
      const cur = readCurrentPlace();
      const prevTop = backStackRef.current[backStackRef.current.length - 1];
      // Two places on one page are two steps back; the same place again is one.
      if (!prevTop || prevTop.page !== cur.page || Math.abs(prevTop.topFraction - cur.topFraction) > SAME_PLACE) {
        backStackRef.current.push(cur);
        if (backStackRef.current.length > MAX_HISTORY) backStackRef.current.shift();
      }
      forwardStackRef.current = [];
      syncHistoryState();
    },
    [readCurrentPlace, syncHistoryState],
  );

  const goBack = useCallback(() => {
    const entry = backStackRef.current.pop();
    if (!entry) return false;
    forwardStackRef.current.push(readCurrentPlace());
    if (forwardStackRef.current.length > MAX_HISTORY) forwardStackRef.current.shift();
    syncHistoryState();
    onPageChange(entry.page);
    onRestorePlaceRef.current?.(entry);
    return true;
  }, [onPageChange, readCurrentPlace, syncHistoryState]);

  const goForward = useCallback(() => {
    const entry = forwardStackRef.current.pop();
    if (!entry) return false;
    backStackRef.current.push(readCurrentPlace());
    if (backStackRef.current.length > MAX_HISTORY) backStackRef.current.shift();
    syncHistoryState();
    onPageChange(entry.page);
    onRestorePlaceRef.current?.(entry);
    return true;
  }, [onPageChange, readCurrentPlace, syncHistoryState]);

  const goToPage = useCallback(
    (next: number) => {
      const clamped = Math.min(totalRef.current, Math.max(1, next));
      if (clamped !== pageRef.current) onPageChange(clamped);
    },
    [onPageChange],
  );

  const paired = zoom === "two-page";
  const prevPage = useCallback(() => goToPage(steppedPage(pageRef.current, -1, paired)), [goToPage, paired]);
  const nextPage = useCallback(() => goToPage(steppedPage(pageRef.current, 1, paired)), [goToPage, paired]);

  // Page Up/Down move by a screenful rather than by a page: with the document
  // on one surface, a "page" of scrolling is what the reader can see, which is
  // not the same thing as a sheet of paper.
  const scrollByViewport = useCallback((direction: -1 | 1) => {
    const node = scrollerRef.current;
    if (!node) return false;
    node.scrollBy({ top: direction * Math.max(120, node.clientHeight - 64), behavior: "auto" });
    return true;
  }, []);

  // Where whole pages are shown, a screen is a page or a pair (53.0): less than one drifted a little further
  // off the page's edge at every press. A page too tall for the view is still read by the screenful.
  const readOn = useCallback(
    (direction: -1 | 1) => {
      const node = scrollerRef.current;
      if (!wholePages) return scrollByViewport(direction);
      const slot = node?.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${pageRef.current}"]`);
      if (!node || (slot && slot.offsetHeight > node.clientHeight)) return scrollByViewport(direction);
      if (direction > 0) nextPage();
      else prevPage();
      return true;
    },
    [wholePages, scrollByViewport, nextPage, prevPage],
  );

  // Home and End go to the ends of the document, not to the top of the first
  // or last page. While the preview flipped, "go to page 1" and "go to the
  // start" were the same act; scrolling separated them, and `goToPage` does
  // nothing at all when the page it is asked for is the page already current —
  // so Home did nothing from halfway down page 1, and End did nothing from the
  // top of the last page. The scroll container is what has ends now.
  const scrollToEnd = useCallback(
    (edge: "start" | "end") => {
      const node = scrollerRef.current;
      if (!node) {
        goToPage(edge === "start" ? 1 : totalRef.current);
        return;
      }
      node.scrollTo({ top: edge === "start" ? 0 : node.scrollHeight, behavior: "auto" });
    },
    [goToPage],
  );

  const jumpToPage = useCallback(
    (next: number) => {
      recordJumpFromCurrent(next);
      goToPage(next);
    },
    [recordJumpFromCurrent, goToPage],
  );

  useEffect(() => {
    registerPreviewActions({
      prevPage,
      nextPage,
      goToPage,
      jumpToPage,
      focus: focusPreview,
      zoomIn,
      zoomOut,
      fitWidth: resetZoom,
      fitPage,
      toggleThumbs: () => {
        if (totalRef.current > 1) onToggleThumbsRef.current?.();
      },
      toggleRegion: () => onToggleRegionRef.current?.(),
      back: () => void goBack(),
      forward: () => void goForward(),
    });
    return () => registerPreviewActions(null);
  }, [prevPage, nextPage, goToPage, jumpToPage, focusPreview, zoomIn, zoomOut, resetZoom, fitPage, goBack, goForward]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((isTypingTarget(e.target) && !passesAskBox(e)) || isOverlayOpen()) return;
      // The chat column and the sidebars (outline, thumbnails) scroll themselves (v25 B-12).
      const OWN_SCROLL = ".chat-column, .thumb-sidebar";
      const inChatColumn =
        (e.target instanceof Element && !!e.target.closest(OWN_SCROLL)) ||
        (document.activeElement instanceof Element && !!document.activeElement.closest(OWN_SCROLL));
      const isJumpHistoryChord =
        e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight");
      if (inChatColumn && !(e.metaKey || e.ctrlKey) && !isJumpHistoryChord) return;
      /*
       * Zoom on the chord every reader already knows (17.0), before the
       * modifier guard below — that guard exists to keep page keys unmodified.
       * `=` is what `+` produces without shift, and both spellings are accepted
       * because the key a reader presses depends on their keyboard.
       */
      if (e.metaKey || e.ctrlKey) {
        if (e.altKey) return;
        const keyLower = e.key.toLowerCase();
        if (keyLower === "z" && (window.getSelection()?.isCollapsed ?? true)) {
          const applied = e.shiftKey ? redoMarkChange(doc.path) : undoMarkChange(doc.path);
          if (applied) {
            e.preventDefault();
            return;
          }
        }
        if (!e.metaKey && !e.shiftKey && keyLower === "y" && (window.getSelection()?.isCollapsed ?? true)) {
          if (redoMarkChange(doc.path)) {
            e.preventDefault();
            return;
          }
        }
        if (e.key === "=" || e.key === "+") {
          zoomIn();
          e.preventDefault();
          return;
        }
        if (e.key === "-" || e.key === "_") {
          zoomOut();
          e.preventDefault();
          return;
        }
        if (e.key === "0") {
          resetZoom();
          e.preventDefault();
          return;
        }
        if (e.key === "9") {
          fitPage();
          e.preventDefault();
          return;
        }
        // ⌘↑ and ⌘↓ too: a Mac's own keys for the two ends (54.0).
        const edge =
          e.key === "Home" || (e.metaKey && e.key === "ArrowUp") ? "start"
          : e.key === "End" || (e.metaKey && e.key === "ArrowDown") ? "end"
          : null;
        if (edge && !e.shiftKey) {
          if (!inChatColumn) {
            scrollToEnd(edge);
            e.preventDefault();
          }
          return;
        }
        if (!e.shiftKey && e.key.toLowerCase() === "b" && totalRef.current > 1 && onToggleThumbsRef.current) {
          onToggleThumbsRef.current();
          e.preventDefault();
          return;
        }
        return;
      }
      if (e.altKey) {
        if (!e.shiftKey && e.key === "ArrowLeft") {
          if (goBack()) e.preventDefault();
        } else if (!e.shiftKey && e.key === "ArrowRight") {
          if (goForward()) e.preventDefault();
        }
        return;
      }
      switch (e.key) {
        case "PageDown":
          if (readOn(1)) e.preventDefault();
          break;
        case "PageUp":
          if (readOn(-1)) e.preventDefault();
          break;
        /*
         * j/k, the reading keys: a viewport at a time, like PageDown/PageUp.
         * Bound to the scroll rather than to a page turn so they never skip
         * past the paragraph the reader is in the middle of.
         */
        case "j":
          if (readOn(1)) e.preventDefault();
          break;
        case "k":
          if (readOn(-1)) e.preventDefault();
          break;
        /*
         * Space / Shift+Space, a screen at a time (v34), as every reader and
         * browser does it — unless a button or link has the focus, where Space
         * is that control's own key and pressing it must still press it.
         */
        case " ": {
          const focused = document.activeElement;
          if (focused instanceof Element && focused.closest('button, a[href], [role="button"], [role="menuitem"], [role="tab"], summary, select')) break;
          if (readOn(e.shiftKey ? -1 : 1)) e.preventDefault();
          break;
        }
        /*
         * The page's own arrows, wherever the focus is (53.0): after opening a document, a page number or a
         * zoom they did nothing until the page was clicked. Inside the page the browser scrolls; a list or a
         * row of choices keeps its arrows.
         */
        case "ArrowDown":
        case "ArrowUp": {
          const node = scrollerRef.current;
          const focused = document.activeElement;
          if (!node || node.contains(focused) || focused?.closest(OWN_ARROWS)) break;
          node.scrollBy({ top: e.key === "ArrowDown" ? LINE_PX : -LINE_PX, behavior: "auto" });
          e.preventDefault();
          break;
        }
        case "Home":
          scrollToEnd("start");
          e.preventDefault();
          break;
        case "End":
          scrollToEnd("end");
          e.preventDefault();
          break;
        case "ArrowRight":
          nextPage();
          e.preventDefault();
          break;
        case "ArrowLeft":
          prevPage();
          e.preventDefault();
          break;
        default:
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    doc.path,
    nextPage,
    prevPage,
    readOn,
    scrollToEnd,
    zoomIn,
    zoomOut,
    resetZoom,
    fitPage,
    goBack,
    goForward,
  ]);

  return {
    zoom,
    resolvedScale,
    wholePages,
    quality,
    handleZoomChange: bumpZoom,
    handlePinchZoom,
    onScaleResolved,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleFitPage,
    bindScroller,
    focusPreview,
    prevPage,
    nextPage,
    recordJumpFromCurrent,
    canGoBack: historyState.back > 0,
    canGoForward: historyState.forward > 0,
    backPage: historyState.backPage,
    forwardPage: historyState.forwardPage,
    goBack,
    goForward,
  };
}
