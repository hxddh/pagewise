import { joinBrokenWords, splitQuote, withQuote } from "../../lib/quoted-draft";
import { FRAME_PADDING, frameAround } from "./page-layout";
import { Activity, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { registerSidebarAction } from "../../lib/preview-actions";
import { useI18n } from "../../i18n";
import { useToast } from "../../hooks/useToast";
import {
  clearActiveReaderSelection,
  pinActiveReaderSelectionForDraft,
  setActiveReaderSelection,
} from "../../lib/active-selection";
import { getHoveredHighlight, subscribeHoveredHighlight } from "../../lib/hover-highlight";
import { isOverlayOpen, isTypingTarget } from "../../lib/shortcut-guards";
import { isCommandKey, modKey, shiftKey } from "../../lib/shortcut-display";
import { usePageIndexStatus } from "../../hooks/usePageIndexStatus";
import { getPageIndexState, clearPageIndexState } from "../../lib/index-events";
import { sanitizeIndexErrorDetail } from "../../lib/index-error-display";
import { getPageTextLen, pageHasIndexableText } from "../../lib/doc-text";
import { indexPageInBackground, OCR_TRUSTED_CONFIDENCE } from "../../document/index-queue";
import { cachedOcrPage, ocrEnabled } from "../../lib/ocr/ocr-service";
import { useSettled } from "../../lib/use-settled";
import { isImeComposing } from "../../lib/ime";
import { usePdfViewer, type ReaderPlace } from "./usePdfViewer";
import { useReadingPlace } from "./useReadingPlace";
import { useReadingSection } from "./useReadingSection";
import { useAskSelection, type AskSelection } from "./useAskSelection";
import { useWholeDocument } from "./useWholeDocument";
import { wholeWords } from "./whole-words";
import { popupMenu, type PopupMenuItem } from "../../lib/native-popup-menu";
import { PopupMenuFallback, type FallbackMenu } from "../../components/PopupMenuFallback";
import { requestOpenDocSearch } from "../../lib/events";
import { selectionCopyText, selectionQuote } from "./selection-quote";
import { SearchHighlight } from "./SearchHighlight";
import { LinkLayer } from "./LinkLayer";
import { AnnotationLayer } from "./AnnotationLayer";
import { MarkLayer } from "./MarkLayer";
import { FindingLayer } from "./FindingLayer";
import { RegionSelectLayer } from "./RegionSelectLayer";
import { PageScroller, type SubPageScrollTarget } from "./PageScroller";
import { PageGutter, type PageMarginBox } from "./PageGutter";
import { ReadingLine } from "./ReadingLine";
import { readRegion } from "./region-snapshot";
import { MarginAsk, type MarginAskState } from "./MarginAsk";
import { ImagePage } from "./ImagePage";
import { useLostMark } from "./useLostMark";
import { useMarkRevision } from "./useMarks";
import { useRevealedCitation, useSearchHit } from "./useSearchHit";
import { CitationHighlight, type RevealedCitation } from "./CitationHighlight";
import { pdfRectToBox, quoteBoxes, topLeftRectToBox, type HighlightBox } from "./search-highlight";
import { sidebarTabState } from "./sidebar-tabs";
import { observeSettled } from "../../lib/pane-slide";
import { SIDEBAR_PANEL_IDS } from "../../lib/panel-ids";
import { addMark, getMarks, MARK_COLORS, putMarkBack, setMarkColor, type Mark, type NewMark } from "../../lib/mark-store";
import { takeMarkOff } from "../../lib/mark-removal";
import { getFindings } from "../../lib/finding-store";
import { placeFinding } from "../../lib/finding-anchors";
import { getPageGeometry } from "../../lib/pdf";
import { clientRectToPageRect } from "./selection-quote";
import { askToOpenLink } from "../../lib/open-link";
import { readingSection, subscribeReadingSection } from "../../lib/reading-section";
import { spotTop, type JumpSpot } from "../../lib/jump-spot";
import type { DocHeading, LoadedDocument, PdfRect } from "../../lib/types";
import { Button } from "../../components/ui/Button";
import { PreviewToolbar } from "../../components/PreviewToolbar";
import { ThumbnailSidebar } from "../../components/ThumbnailSidebar";
import { OutlineSidebar } from "../../components/OutlineSidebar";
import { SidebarEdge } from "../../components/SidebarEdge";
import { SlidePane } from "../../components/SlidePane";
import { OutlineCatalog } from "../../components/OutlineCatalog";
import { overridesByAnchorPage } from "../../document/knowledge-graph";
import { useKnowledgeGraph } from "../../hooks/useKnowledgeGraph";
import { OverrideChip } from "./OverrideChip";
import { clearAlong, wordsInRow } from "../../lib/beside-words";
import { usableOutline } from "../../lib/outline-nav";
import { sectionMapFor, subscribeSectionMaps } from "../../lib/section-map-store";
import { pageSpan } from "../../document/section-map";
import { DocumentSearch, type LiveFind } from "../../components/DocumentSearch";
import { Tabs } from "../../components/ui/Tabs";
import { cutQuote } from "../../lib/quote-cut";
import { AskedHighlight, useAskedPassage } from "./useAskedPassage";
import type { AnswerNote, PageCitation } from "../../lib/page-citations";

function clampSelectionAnchor(
  x: number,
  y: number,
  panel: HTMLElement | null,
): { left: number; top: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const rect = panel?.getBoundingClientRect();
  const minX = (rect ? rect.left : 0) + 104;
  const maxX = Math.max(minX, (rect ? rect.right : vw) - 104);
  const minY = (rect ? rect.top : 0) + 52;
  const maxY = Math.max(minY, (rect ? rect.bottom : vh) - 16);
  return {
    left: Math.min(maxX, Math.max(minX, x)),
    top: Math.min(maxY, Math.max(minY, y)),
  };
}

/** As `.selection-actions` is moved up. */
const OVER_WORDS = 8;

/**
 * The floating action bar beside a selection, kept inside the panel.
 *
 * The clamp needs the panel's box, which is the DOM's to say: it is measured
 * after the bar mounts, before paint, rather than read from a ref while
 * rendering (42.x — that read kept the compiler off `PreviewPane`).
 */
function SelectionActions({
  x,
  y,
  bottom = y,
  wide = 0,
  panelRef,
  ...rest
}: { x: number; y: number; bottom?: number; wide?: number; panelRef: React.RefObject<HTMLElement | null> } & React.ComponentProps<"div">) {
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const { left, top } = clampSelectionAnchor(x, y, panelRef.current);
    const { offsetWidth: w, offsetHeight: h } = bar;
    const own = { left: x - wide / 2, right: x + wide / 2, top: y, bottom };
    const over = { left: left - w / 2, right: left + w / 2, top: top - OVER_WORDS - h, bottom: top - OVER_WORDS };
    // Off the words of the line above, where there is room beside them (61.0).
    const view = panelRef.current?.getBoundingClientRect();
    const clear = view && wide > 0 ? clearAlong(over, own, wordsInRow(over.top, over.bottom), view) : over.left;
    bar.style.left = `${clear + w / 2}px`;
    bar.style.top = `${top}px`;
    // Its passage scrolled out of sight takes the bar with it (53.0); clamped, it stood at the edge for nothing.
    const panel = panelRef.current?.getBoundingClientRect();
    const away = panel && (bottom < panel.top + 40 || y > panel.bottom - 16);
    bar.style.visibility = away ? "hidden" : "";
  }, [x, y, bottom, wide, panelRef]);
  return <div ref={barRef} className="float selection-actions" {...rest} />;
}

/** Past the room `spotTop` leaves above a place, as a part of a page: the place itself. */
const LANDED = 0.012;

/** A page and the 200px strip beside it need this much. */
const NARROW_PANE = 760;

/**
 * The page's text length from the document text store, re-read when the
 * page's index state moves — which is when that store gains the page's text.
 * The state is a parameter for the compiler's sake: a compiled component reuses a call's result until an argument
 * changes, and the store is not React state.
 */
function pageTextLenAsOf(
  path: string,
  page: number,
  pages: LoadedDocument["pages"],
  indexState: unknown,
): number {
  void indexState;
  return getPageTextLen(path, page, pages);
}

/** How long the page has to stay put before it counts as being read. */
const INDEX_SETTLE_MS = 500;
const INDEX_SETTLE_LOCAL_OCR_MS = 100;

interface PreviewPaneProps {
  doc: LoadedDocument;
  /** A line over the page. */
  notice?: React.ReactNode;
  page: number;
  onPageChange: (page: number) => void;
  /** Where on its page a reopened document was left. */
  resume?: ReaderPlace | null;
  onReadTo?: (place: ReaderPlace) => void;
  prefsRevision?: number;
  onOpenAiSettings?: () => void;
  onAskAboutSelection?: (text: string) => void;
  /** Words selected as the ask box takes the caret: over the question, only in place of this quote (null: none). */
  onTakePassage?: (text: string, inPlaceOf: string | null) => void;
  /** The passage over the question being written, as the draft has it. */
  askedQuote?: string | null;
  /** The record entry the reader picked in the other column, if any. */
  selectedFindingId?: string | null;
  onSelectFinding?: (id: string | null) => void;
  /** The mark the reader picked — on the page, in the margin, or in the record. */
  selectedMarkId?: string | null;
  onSelectMark?: (id: string | null) => void;
  /** A citation the reader followed from an answer, to light on its page. */
  revealedCitation?: RevealedCitation | null;
  /** Answers citing each page, for the margin's indigo dots. */
  citations?: Map<number, PageCitation[]> | null;
  /** Answers' sentences citing each page, with their states, for the column. */
  notes?: Map<number, AnswerNote[]> | null;
  /** Bring the answer that cited a page back in front of the reader. */
  onRevealMessage?: (messageId: string) => void;
  /**
   * True while the panel is closed: the margin is then the column (20.0) and
   * reserves its width, so a short answer and its states sit beside the page
   * without the panel having to open.
   */
  marginColumn?: boolean;
  /** Floating Ask bar state when the chat column is closed (Living Margin). */
  marginAsk?: MarginAskState;
  /** Read the pages the sweep left — the scan-all flow with its confirmation (22.0). */
  onReadRest?: () => void;
}

function PreviewPaneInner({
  doc,
  notice,
  page,
  onPageChange,
  resume = null,
  onReadTo,
  prefsRevision = 0,
  onOpenAiSettings,
  onAskAboutSelection,
  onTakePassage,
  askedQuote = null,
  selectedFindingId = null,
  onSelectFinding,
  selectedMarkId = null,
  onSelectMark,
  revealedCitation = null,
  citations = null,
  notes = null,
  onRevealMessage,
  marginColumn = false,
  marginAsk,
  onReadRest,
}: PreviewPaneProps) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [thumbsVisible, setThumbsVisible] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<"pages" | "outline">("pages");
  const [regionMode, setRegionMode] = useState(false);
  const [altRegionActive, setAltRegionActive] = useState(false);
  const [altDragSeed, setAltDragSeed] = useState<{
    page: number;
    pointerId: number;
    clientX: number;
    clientY: number;
    nonce: number;
  } | null>(null);
  const altSeedNonceRef = useRef(0);
  const [pendingRegion, setPendingRegion] = useState<{
    page: number;
    pdfRect: PdfRect;
    text: string;
    x: number;
    y: number;
    box: { left: string; top: string; width: string; height: string }; // % of the page, shown while it is read
    reading?: boolean;
  } | null>(null);
  const markRevision = useMarkRevision(doc.path);
  // The section map, once the assistant has built one (38.0): each section's line under its outline entry.
  const sectionMap = useSyncExternalStore(subscribeSectionMaps, () => sectionMapFor(doc.path, doc.identity, doc.stamp ?? ""));
  // What the reader searched for when they jumped here, so the hit can be
  // marked on the page. Forgotten as soon as they navigate away from it — see
  // `useSearchHit`, which is where that rule lives.
  // The words being looked for, lit on every page while the find bar is open (52.0).
  const [live, setLive] = useState<LiveFind | null>(null);
  const liveQuery = live?.query ?? null;
  const [searchHit, setSearchHit] = useSearchHit(page, doc.path, liveQuery);
  const citation = useRevealedCitation(page, revealedCitation);
  const [scrollTarget, setScrollTarget] = useState<SubPageScrollTarget | null>(null);
  const targetNonceRef = useRef(0);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // Too narrow for the strip and a page side by side (52.0): it lies over the page while the reader
  // picks from it, and goes with the pick, instead of leaving the page a third of the window.
  const narrowRef = useRef(false);
  const [narrow, setNarrow] = useState(false); // as it was opened: one that must go leaves from where it stands (58.0)
  const showThumbs = useCallback((show: boolean | ((shown: boolean) => boolean)) => {
    setNarrow(narrowRef.current);
    setThumbsVisible(show);
  }, []);
  const toggleThumbs = useCallback(() => showThumbs((v) => !v), [showThumbs]);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    return observeSettled(panel, () => {
      const now = panel.clientWidth > 0 && panel.clientWidth < NARROW_PANE;
      if (now === narrowRef.current) return;
      narrowRef.current = now;
      if (now) setThumbsVisible(false);
      else setNarrow(false);
    });
  }, []);
  const closeOverlaidThumbs = () => {
    if (narrowRef.current) setThumbsVisible(false);
  };
  // The assistant opens the sidebar on a tab the way the toolbar does (45.0).
  useEffect(() => {
    registerSidebarAction((tab) => {
      setSidebarTab(tab);
      showThumbs(true);
    });
    return () => registerSidebarAction(null);
  }, [showThumbs]);
  const toggleRegion = useCallback(() => setRegionMode((v) => !v), []);
  const handleRestorePlace = useCallback((place: { page: number; topFraction: number }) => {
    targetNonceRef.current += 1;
    setScrollTarget({
      page: place.page,
      topFraction: place.topFraction,
      heightFraction: 0.05,
      nonce: targetNonceRef.current,
      exact: true,
    });
  }, []);
  useEffect(() => {
    if (resume) handleRestorePlace(resume);
  }, [resume, handleRestorePlace]);
  // The reader turned the page: a place still being looked for is no longer wanted (`jumpToSpot`).
  const turnPage = useCallback(
    (target: number) => {
      targetNonceRef.current += 1;
      onPageChange(target);
    },
    [onPageChange],
  );
  useEffect(() => {
    targetNonceRef.current += 1;
  }, [doc.path]);
  const viewer = usePdfViewer({
    doc,
    page,
    onPageChange: turnPage,
    prefsRevision,
    onToggleThumbs: toggleThumbs,
    onToggleRegion: toggleRegion,
    onRestorePlace: handleRestorePlace,
  });

  // Two pages side by side leave no room for the cards: each page's marks are
  // dots in its own outer margin then, as they are beside an open panel (48.0).
  // So they are while an answer is up (59.0).
  const [asking, setAsking] = useState(false);
  const noteColumn = marginColumn && !asking && viewer.zoom !== "two-page";

  const jumpWithHistory = useCallback(
    (target: number) => {
      viewer.recordJumpFromCurrent(target);
      turnPage(target);
    },
    [viewer, turnPage],
  );

  // Recovered from the page text when the document was opened; a document with
  // no headings simply has no tab to switch to. One without any still gets an
  // outline once it has a map: its runs of pages.
  const outline = useMemo(() => {
    const bookmarks = usableOutline(doc.outline, doc.totalPages);
    return bookmarks.length > 0
      ? bookmarks
      : (sectionMap ?? []).map((s): DocHeading => ({ title: s.title || t("preview.sectionPages", { pages: pageSpan(s) }), page: s.from, level: 1 }));
  }, [doc.outline, doc.totalPages, sectionMap, t]);
  // The section the reader is in: the header's, the outline's active entry (39.0), and the suggestions' (55.0).
  const { onRead, onLand } = useReadingSection(doc, outline, targetNonceRef);
  const section = useSyncExternalStore(subscribeReadingSection, () => readingSection(doc.path));

  // To a place on a page, not only the page (51.0). Finding it takes a moment; a jump asked for
  // meanwhile wins, and a place that cannot be found is the page's top, as it always was.
  const jumpToSpot = useCallback(
    async (spot: JumpSpot, heading?: DocHeading) => {
      targetNonceRef.current += 1;
      const nonce = targetNonceRef.current;
      const target = Math.max(1, Math.min(doc.kind === "pdf" ? doc.totalPages : 1, spot.page));
      const topFraction = target === spot.page ? await spotTop(doc.path, spot) : null;
      if (nonce !== targetNonceRef.current) return;
      const land = () => onLand({ page: target, fraction: (topFraction ?? 0) + LANDED }, scrollerRef.current?.scrollTop ?? 0, heading);
      if (topFraction === null) {
        jumpWithHistory(target);
        if (heading) land();
        return;
      }
      viewer.recordJumpFromCurrent(target, true);
      setScrollTarget({ page: target, topFraction, heightFraction: 0.05, nonce, exact: true });
      onPageChange(target);
      land();
    },
    [doc, jumpWithHistory, viewer, onPageChange, onLand],
  );

  useEffect(() => {
    const clearAttr = () => panelRef.current?.removeAttribute("data-alt-ready");
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Alt" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !isTypingTarget(e.target) &&
        !isOverlayOpen()
      ) {
        panelRef.current?.setAttribute("data-alt-ready", "true");
      } else {
        clearAttr();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt" || !e.altKey) clearAttr();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearAttr);
    return () => {
      clearAttr();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearAttr);
    };
  }, []);

  useEffect(() => {
    if (!altRegionActive) return;
    const end = () => {
      setAltRegionActive(false);
      setAltDragSeed(null);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
  }, [altRegionActive]);

  const handleSearchFocusBox = useCallback(
    (box: HighlightBox) => {
      if (!searchHit) return;
      targetNonceRef.current += 1;
      setScrollTarget({
        page: searchHit.page,
        topFraction: box.top,
        heightFraction: box.height,
        leftFraction: box.left,
        widthFraction: box.width,
        nonce: targetNonceRef.current,
      });
    },
    [searchHit],
  );

  useEffect(() => {
    if (!revealedCitation?.rects?.length) return; // an image's too: its geometry is its own pixel frame
    let cancelled = false;
    void getPageGeometry(doc.path, revealedCitation.page)
      .then((geometry) => {
        if (cancelled) return;
        const frame = frameAround(quoteBoxes(revealedCitation.rects, geometry));
        if (!frame) return;
        targetNonceRef.current += 1;
        setScrollTarget({
          page: revealedCitation.page,
          ...frame,
          nonce: targetNonceRef.current,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [doc.path, revealedCitation?.nonce, revealedCitation?.page, revealedCitation?.rects]);

  const revealedFindingRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedFindingId) {
      revealedFindingRef.current = null;
      return;
    }
    const key = `${doc.path}\0${selectedFindingId}`;
    if (revealedFindingRef.current === key) return;
    const finding = getFindings(doc.path).find((f) => f.id === selectedFindingId);
    if (!finding) return;
    let cancelled = false;
    void Promise.all([placeFinding(doc.path, finding), getPageGeometry(doc.path, page)])
      .then(([placement, geometry]) => {
        if (cancelled) return;
        if (
          (placement.status === "located" || placement.status === "mismatch") &&
          placement.anchor.page === page
        ) {
          revealedFindingRef.current = key;
          const box = pdfRectToBox(placement.anchor.bounds, geometry);
          targetNonceRef.current += 1;
          setScrollTarget({
            page,
            topFraction: box.top,
            heightFraction: box.height,
            leftFraction: box.left,
            widthFraction: box.width,
            nonce: targetNonceRef.current,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [doc.path, page, selectedFindingId]);

  // Once per selection (48.0): its page becoming current again, on the way back
  // through the document, is reading and not another request to see the mark.
  const revealedMarkRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedMarkId) {
      revealedMarkRef.current = null;
      return;
    }
    const key = `${doc.path}\0${selectedMarkId}`;
    if (revealedMarkRef.current === key) return;
    const mark = getMarks(doc.path).find((m) => m.id === selectedMarkId);
    if (!mark || mark.page !== page || mark.rects.length === 0) return;
    let cancelled = false;
    void getPageGeometry(doc.path, mark.page)
      .then((geometry) => {
        if (cancelled) return;
        const frame = frameAround(mark.rects.map((r) => topLeftRectToBox(r, geometry)));
        if (!frame) return;
        revealedMarkRef.current = key;
        targetNonceRef.current += 1;
        setScrollTarget({
          page: mark.page,
          ...frame,
          nonce: targetNonceRef.current,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [doc.path, page, selectedMarkId]);

  // Bumped whenever the view changes or this pane goes away, so an in-flight
  // selection read can tell that its answer no longer belongs anywhere.
  const quoteRun = useRef(0);
  // Bumped by each ask: an earlier ask whose quote resolves last must not replace a later one (v31.4).
  const askRun = useRef(0);
  useEffect(() => () => {
    quoteRun.current += 1;
  }, [doc.path]);
  // The panel itself, so the in-document search can portal into its box
  // rather than over the whole window.
  const panelRef = useRef<HTMLDivElement | null>(null);
  useReadingPlace(panelRef, page, onReadTo);
  const bindViewer = viewer.bindScroller; // alone: `viewer` is new with every render, and the scroller was let go and bound again
  const bindScroller = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node;
      bindViewer(node);
    },
    [bindViewer],
  );
  const [askSel, clearAskSel] = useAskSelection(scrollerRef);
  const { isWhole, copyWhole } = useWholeDocument(scrollerRef, doc.path, (count) => showToast(t("agent.unscannedPages", { count })));
  const lostMarkId = useLostMark(doc.path, doc.stamp, selectedMarkId, markRevision);
  const { hold: holdAsked, lit: askedBoxes } = useAskedPassage(doc.path, askedQuote);
  /** The quotes the ask box took by itself: only those give way to the next selection it takes. */
  const adoptedRef = useRef<string[]>([]);

  // Sync active PDF text / region selection into the agent's live view context (29.0).
  useEffect(() => {
    if (askSel) {
      setActiveReaderSelection({
        path: doc.path,
        page: askSel.page,
        text: askSel.text,
        kind: "text",
      });
      return;
    }
    if (pendingRegion) {
      setActiveReaderSelection({
        path: doc.path,
        page: pendingRegion.page,
        text: pendingRegion.text,
        kind: "region",
        pdfRect: pendingRegion.pdfRect,
      });
      return;
    }
    setActiveReaderSelection(null);
  }, [doc.path, askSel, pendingRegion]);

  useEffect(() => () => clearActiveReaderSelection(doc.path), [doc.path]);

  const copySelectionCitation = useCallback((target: AskSelection | null = askSel) => {
    if (!target) return;
    const box = target.pageBox;
    const selectionRect = target.rect;
    const selPage = target.page;
    const selPages = target.pages;
    const rawText = target.text;
    const run = quoteRun.current;
    clearAskSel();
    window.getSelection()?.removeAllRanges();
    void selectionCopyText(doc.path, selPage, rawText, selectionRect, box, selPages).then(
      async (resolved) => {
        if (quoteRun.current !== run) return;
        const quote = (resolved.text || rawText).trim();
        if (!quote) return;
        const shortName = doc.name.replace(/\.pdf$/i, "");
        const source = `(${shortName}, ${t("preview.pageHit", { page: selPage })})`;
        // A table is copied as a block with its source under it; quotation marks around rows would be pasted into cells.
        const formatted =
          resolved.structured === "table"
            ? `${quote}\n\n${source}`
            : resolved.structured === "latex"
              ? `${quote} ${source}`
              : `“${quote}” ${source}`;
        try {
          await navigator.clipboard.writeText(formatted);
          showToast(t("toast.citationCopied"), "default");
        } catch {
          showToast(t("toast.copyFailed"), "error");
        }
      },
    );
  }, [askSel, clearAskSel, doc.name, doc.path, showToast, t]);

  // The menu's Copy (47.0): a table or a formula under the selection is copied as the extractor read it,
  // whole — the text layer runs a table's cells together. Anything else is the selected words.
  const copySelection = (target: AskSelection) => {
    const fallback = target.text ?? "";
    void selectionCopyText(doc.path, target.page, fallback, target.rect, target.pageBox, target.pages)
      .then((resolved) => navigator.clipboard.writeText(resolved.structured ? resolved.text : fallback))
      .catch(() => showToast(t("toast.copyFailed"), "error"));
  };

  useEffect(() => {
    if (!askSel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingTarget(e.target) || isOverlayOpen()) return;
      if (isCommandKey(e) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        copySelectionCitation(askSel);
      }
      // Escape lets the selection go, and its bar (53.0).
      if (e.key === "Escape" && !document.querySelector("[data-radix-popper-content-wrapper]")) {
        clearAskSel();
        window.getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [askSel, clearAskSel, copySelectionCitation]);

  // Mark is silent (v34): the highlight is made and the reader keeps reading — no
  // card opens and takes the focus. The note is one step away: click the mark (or
  // its margin dot), or press N straight after marking. An image has no page
  // gutter, so there N has nothing to open. (v32 opened the card on every Mark.)
  const lastMarkRef = useRef<string | null>(null);
  /** The mark opened to write its note, not only picked. */
  const [writeNoteOf, setWriteNoteOf] = useState<string | null>(null);
  const openNote = useCallback(
    (id: string) => {
      setWriteNoteOf(id);
      onSelectMark?.(id);
    },
    [onSelectMark],
  );
  useEffect(() => {
    if (!selectedMarkId) setWriteNoteOf(null);
  }, [selectedMarkId]);
  const createSelectionMarks = useCallback(
    (chosen: AskSelection | null = askSel, withNote = false) => {
      if (!chosen) return;
      const target = wholeWords(chosen, window.getSelection());
      const slices =
        target.pages && target.pages.length > 0
          ? target.pages
          : [{ page: target.page, pageBox: target.pageBox, rects: target.rects }];
      const text = target.text;
      const lost = lostMarkId;
      const run = quoteRun.current;
      clearAskSel();
      window.getSelection()?.removeAllRanges();
      void (async () => {
        try {
          let firstCreatedId: string | null = null;
          const inputs: NewMark[] = [];
          for (const slice of slices) {
            const geometry = await getPageGeometry(doc.path, slice.page);
            if (quoteRun.current !== run) return;
            inputs.push({
              page: slice.page,
              rects: slice.rects.map((r) => clientRectToPageRect(r, slice.pageBox, geometry)),
              text: slice.text || text,
              stamp: doc.stamp ?? "",
            });
          }
          // A lost mark was open: these are its words here, and it keeps its note and colour (56.0).
          if (lost && putMarkBack(doc.path, lost, inputs)) {
            if (withNote) openNote(lost);
            else onSelectMark?.(null);
            if (doc.kind === "pdf" && !withNote) lastMarkRef.current = lost;
            return;
          }
          for (const input of inputs) {
            const mark = addMark(doc.path, input);
            if (!mark) {
              showToast(t("marks.capReached"), "error");
              break;
            }
            if (!firstCreatedId) firstCreatedId = mark.id;
          }
          if (withNote && firstCreatedId) openNote(firstCreatedId);
          else if (doc.kind === "pdf" && firstCreatedId) lastMarkRef.current = firstCreatedId;
        } catch {
          // Nothing to place the mark against; leaving the page unmarked is
          // better than marking it in the wrong spot.
        }
      })();
    },
    [askSel, clearAskSel, doc.kind, doc.path, doc.stamp, lostMarkId, onSelectMark, openNote, showToast, t],
  );

  /** Keep a box drawn on the page; the lost mark that was open goes into it (57.0). Its id, or null when there is no room. */
  const keepRegion = useCallback(
    (region: { page: number; pdfRect: PdfRect; text: string }): string | null => {
      const input: NewMark = { page: region.page, rects: [region.pdfRect], text: region.text, stamp: doc.stamp ?? "", kind: "region" };
      if (lostMarkId && putMarkBack(doc.path, lostMarkId, [input])) {
        onSelectMark?.(null);
        return lostMarkId;
      }
      const mark = addMark(doc.path, input);
      if (!mark) showToast(t("marks.capReached"), "error");
      return mark?.id ?? null;
    },
    [doc.path, doc.stamp, lostMarkId, onSelectMark, showToast, t],
  );

  // N, right after Mark: open the note of the mark just made. A new selection forgets it, and N keeps that one
  // and opens its note (58.0).
  useEffect(() => {
    if (askSel) lastMarkRef.current = null;
  }, [askSel]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== "n") return;
      if (isTypingTarget(e.target) || isOverlayOpen()) return;
      if (askSel && doc.kind === "pdf") {
        e.preventDefault();
        createSelectionMarks(askSel, true);
        return;
      }
      const mark = getMarks(doc.path).find((m) => m.id === lastMarkRef.current);
      if (!mark) return;
      lastMarkRef.current = null;
      e.preventDefault();
      // Scrolled away since: its page first, or the note opens where the reader is not (55.0).
      if (mark.page !== page) jumpWithHistory(mark.page);
      openNote(mark.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [askSel, createSelectionMarks, doc.kind, doc.path, page, jumpWithHistory, openNote]);

  // `adopt`: the ask box took the caret with words selected (55.0). They go over the question at once, as the
  // reader may already be typing, and the caret is left where it is.
  const askAboutSelection = useCallback(
    (target: AskSelection | null = askSel, adopt = false) => {
      if (!target || !onAskAboutSelection) return;
      if (adopt && askedQuote !== null && !adoptedRef.current.includes(askedQuote)) return;
      const box = target.pageBox;
      const selectionRect = target.rect;
      const selPage = target.page;
      const selPages = target.pages;
      const rawText = target.text;
      const run = quoteRun.current;
      const ask = ++askRun.current;
      pinActiveReaderSelectionForDraft({
        path: doc.path,
        page: selPage,
        text: rawText,
        kind: "text",
      });
      const over = (text: string) => withQuote(joinBrokenWords(text), "");
      const asWords = splitQuote(over(cutQuote(rawText))).quote;
      clearAskSel();
      if (adopt) {
        adoptedRef.current = asWords ? [asWords] : [];
        holdAsked(target, adoptedRef.current);
        onTakePassage?.(over(cutQuote(rawText)), askedQuote);
      } else {
        adoptedRef.current = [];
        window.getSelection()?.removeAllRanges();
      }
      void selectionQuote(doc.path, selPage, rawText, selectionRect, box, selPages).then(
        (quote) => {
          if (quoteRun.current !== run || askRun.current !== ask) return;
          const text = over(quote || rawText);
          const asRead = splitQuote(text).quote;
          const quotes = [asWords, asRead].filter((q) => q !== null);
          if (adopt && asRead === asWords) return;
          if (adopt) adoptedRef.current = quotes;
          holdAsked(target, quotes);
          pinActiveReaderSelectionForDraft({
            path: doc.path,
            page: selPage,
            text: joinBrokenWords(quote || rawText),
            kind: "text",
          });
          // Put in place of the words already there, if they still are: the question may have gone, or its passage.
          if (adopt) onTakePassage?.(text, asWords);
          else onAskAboutSelection(text);
        },
      );
    },
    [askSel, askedQuote, clearAskSel, doc.path, holdAsked, onAskAboutSelection, onTakePassage],
  );

  // Words selected, then straight to the question: a click in the box, `/` or ⌘L. Heard as the box takes the
  // focus, before the browser moves its one selection there. Only words in view: not some selected pages ago.
  useEffect(() => {
    if (!askSel) return;
    const onFocusIn = (e: FocusEvent) => {
      const view = scrollerRef.current?.getBoundingClientRect();
      if (!view || !(e.target instanceof Element) || !e.target.matches(".composer textarea, .margin-ask-bar textarea")) return;
      const { top, height } = askSel.rect;
      if (top < view.bottom && top + height > view.top) askAboutSelection(askSel, true);
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [askSel, askAboutSelection]);

  const askButton =
    askSel && onAskAboutSelection ? (
      <Button
        variant="ghost"
        size="md"
        className="ask-selection-btn"
        // Keep the selection alive through the click.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => askAboutSelection(askSel)}
      >
        {t("preview.askAboutSelection")}
      </Button>
    ) : null;

  // Two actions (v32): Ask and Mark. Note folded into Mark (above); Cite is ⇧⌘C,
  // named in the popover's tooltip and in the shortcuts list.
  const markButton =
    askSel ? (
      <Button
        variant="ghost"
        size="md"
        className="mark-selection-btn"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => createSelectionMarks(askSel)}
        title={doc.kind === "pdf" ? t("marks.markHint") : undefined}
        aria-keyshortcuts={doc.kind === "pdf" ? "N" : undefined}
      >
        {t("marks.markSelection")}
      </Button>
    ) : null;

  // Leaving the mode or dismissing a boxed region has to be possible with Escape.
  useEffect(() => {
    if (!regionMode && !pendingRegion) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      // Escape belongs to whatever is above the page first: a dialog, a popover, the search bar, a field (v31.2).
      const above = isOverlayOpen() || isTypingTarget(e.target) || document.querySelector('[role="dialog"], [data-radix-popper-content-wrapper]');
      if (e.key === "Escape" && !above) {
        e.stopPropagation();
        setRegionMode(false);
        setPendingRegion(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [regionMode, pendingRegion]);

  // Search closes and leaves its hit lit, for the chord that steps on; the next Escape puts the light out and keeps
  // the words (57.0). What else is open or chosen goes first: seen as the key arrives, before that has closed itself.
  useEffect(() => {
    if (!searchHit) return;
    let first = false;
    const onArrive = (e: KeyboardEvent) => {
      first =
        e.key === "Escape" && !isImeComposing(e) && !regionMode && !pendingRegion && !isOverlayOpen() && !isTypingTarget(e.target) &&
        (window.getSelection()?.isCollapsed ?? true) &&
        !document.querySelector('[role="dialog"], [data-radix-popper-content-wrapper]');
    };
    const onKey = (e: KeyboardEvent) => {
      if (first && !e.defaultPrevented) setSearchHit(null);
    };
    window.addEventListener("keydown", onArrive, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onArrive, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [searchHit, setSearchHit, regionMode, pendingRegion]);

  useEffect(() => {
    setPendingRegion(null);
  }, [doc.path, page]);

  useEffect(() => {
    if (askSel) setPendingRegion(null);
  }, [askSel]);

  // Silent (60.0): the toolbar has the way back, and a notice of it outlived the next move and covered the outline.
  const handleLinkJump = useCallback((spot: JumpSpot) => void jumpToSpot(spot), [jumpToSpot]);

  // A page with no text of its own indexes itself, and on a scan that is a billed vision call: an
  // unsettled page number would spend one on every page scrolled *past*. The page read is the one
  // you stopped on.
  const indexSettleMs = ocrEnabled() ? INDEX_SETTLE_LOCAL_OCR_MS : INDEX_SETTLE_MS;
  const indexPage = useSettled(doc.kind === "pdf" ? page : 1, indexSettleMs);
  const indexState = usePageIndexStatus(doc.path, indexPage);
  const pageTextLen = pageTextLenAsOf(doc.path, indexPage, doc.pages, indexState);

  useEffect(() => {
    // Its words are still being read (61.0): every text PDF started the recognition engine here, a gigabyte kept until quit.
    if (doc.extracting) return;
    if (pageHasIndexableText(doc.path, indexPage, doc.pages)) return;
    const state = getPageIndexState(doc.path, indexPage);
    if (state?.status === "indexing") return;
    if (state?.status === "failed") return;
    if (state?.status === "done" && pageHasIndexableText(doc.path, indexPage, doc.pages)) {
      return;
    }
    indexPageInBackground(doc.path, indexPage);
  }, [doc.path, doc.kind, doc.extracting, indexPage, pageTextLen]);

  const transientRetryRef = useRef(0);

  useEffect(() => {
    transientRetryRef.current = 0;
  }, [doc.path, indexPage]);

  useEffect(() => {
    const state = getPageIndexState(doc.path, indexPage);
    if (state?.status !== "failed") return;
    const detail = sanitizeIndexErrorDetail(state.error);
    const transient = detail === "timeout";
    if (!transient) return;
    if (transientRetryRef.current >= 6) return;

    const delayMs = Math.min(30_000, 4000 * 2 ** transientRetryRef.current);
    const timer = window.setTimeout(() => {
      if (pageHasIndexableText(doc.path, indexPage, doc.pages)) return;
      transientRetryRef.current += 1;
      clearPageIndexState(doc.path, indexPage);
      indexPageInBackground(doc.path, indexPage);
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [doc.path, doc.kind, indexPage, indexState?.status, indexState?.error, indexState?.failureReason]);

  const indexHint = useMemo(() => {
    // Three things to say about a page, and silence when it is fine (16.0):
    // being read, read but worth checking, could not be read. "Indexed ·
    // vision model" and "Read on this computer · 96% confidence" on every
    // readable page told the reader how, when all they needed was whether.
    const hasText = pageHasIndexableText(doc.path, indexPage, doc.pages);
    if (hasText) {
      const pageSource = doc.pages.find((p) => p.page === indexPage)?.source;
      const read = pageSource === "ocr" ? cachedOcrPage(doc.path, indexPage) : undefined;
      if (read && read.confidence < OCR_TRUSTED_CONFIDENCE) {
        return t("preview.readPoorly", { confidence: String(Math.round(read.confidence)) });
      }
      return null;
    }
    if (indexState?.status === "indexing") return t("preview.reading");
    if (indexState?.status === "failed") {
      let hint: string;
      switch (indexState.failureReason) {
        case "vision_failed":
          hint = t("preview.indexFailedNeedVision");
          break;
        case "insufficient_text":
          hint = t("preview.indexFailedInsufficient");
          break;
        default:
          hint = t("preview.indexFailedUnknown");
      }
      const detail = sanitizeIndexErrorDetail(indexState.error);
      if (detail && detail !== indexState.failureReason) {
        return `${hint} · ${t(`preview.indexError.${detail}`)}`;
      }
      return hint;
    }
    if (pageTextLen === 0) return t("preview.reading");
    return null;
  }, [doc.path, doc.pages, indexPage, indexState, pageTextLen, t]);

  const indexHintActionable =
    indexState?.status === "failed" &&
    indexState.failureReason === "vision_failed" &&
    !!onOpenAiSettings;

  const showRetryOnVisionFailed =
    indexState?.status === "failed" && indexState.failureReason === "vision_failed";

  const indexFailed = indexState?.status === "failed";

  const retryIndex = () => {
    clearPageIndexState(doc.path, indexPage);
    indexPageInBackground(doc.path, indexPage);
  };

  const totalPages = doc.kind === "pdf" ? doc.totalPages : 1;

  // One function for every page rather than a closure per page: the scroller
  // re-renders on every frame of a scroll, and a fresh function each time would
  // make `PageSlot`'s memo miss, re-reconciling every mounted page and all four
  // of its overlay layers sixty times a second.
  const renderOverlays = useCallback(
    (slotPage: number, state?: { textLayerActive: boolean }) => {
      const citationRects =
        citation?.page === slotPage
          ? citation.rects
          : citation?.secondPage?.page === slotPage
            ? citation.secondPage.rects
            : null;
      return (
        <>
          {searchHit?.page !== slotPage && liveQuery && (
            <SearchHighlight path={doc.path} page={slotPage} query={liveQuery} focusIndex={live?.page === slotPage ? live.matchOnPage : -1} textLayerActive={state?.textLayerActive} />
          )}
          {searchHit?.page === slotPage && (
            <SearchHighlight
              path={doc.path}
              page={slotPage}
              query={searchHit.query}
              focusIndex={searchHit.matchOnPage ?? 0}
              textLayerActive={state?.textLayerActive}
              onFocusBox={handleSearchFocusBox}
            />
          )}
          {citationRects && citationRects.length > 0 ? (
            <CitationHighlight path={doc.path} page={slotPage} rects={citationRects} textLayerActive={state?.textLayerActive} />
          ) : (
            <HoverCitationHighlight path={doc.path} page={slotPage} textLayerActive={state?.textLayerActive} />
          )}
          <AskedHighlight boxes={askedBoxes?.get(slotPage)} />
          {pendingRegion?.page === slotPage && <div className="pdf-region-band" style={pendingRegion.box} />}
          <RegionSelectLayer
            active={regionMode || altRegionActive}
            seed={altDragSeed?.page === slotPage ? altDragSeed : null}
            onRegion={(rect, pageBox) => {
              setRegionMode(false);
              setAltRegionActive(false);
              setAltDragSeed(null);
            const anchorX = rect.left + rect.width / 2;
            const anchorY = Math.max(48, rect.top);
            const run = quoteRun.current;
            void (async () => {
              try {
                const geometry = await getPageGeometry(doc.path, slotPage);
                if (quoteRun.current !== run) return;
                const pdfRect = clientRectToPageRect(rect, pageBox, geometry);
                const [x, y, w, h] = [rect.left - pageBox.left, rect.top - pageBox.top, rect.width, rect.height];
                const box = { left: `${(100 * x) / pageBox.width}%`, top: `${(100 * y) / pageBox.height}%`, width: `${(100 * w) / pageBox.width}%`, height: `${(100 * h) / pageBox.height}%` };
                // The box and its actions show at once; its words follow (v31.1).
                if (onAskAboutSelection) setPendingRegion({ page: slotPage, pdfRect, text: "", x: anchorX, y: anchorY, box, reading: true });
                const text = await readRegion(doc.path, slotPage, pdfRect, geometry).catch(() => "");
                if (quoteRun.current !== run) return;
                if (onAskAboutSelection) {
                  setPendingRegion((cur) => (cur?.pdfRect === pdfRect ? { ...cur, text, reading: false } : cur));
                } else {
                  const id = keepRegion({ page: slotPage, pdfRect, text });
                  if (id) onSelectMark?.(id);
                }
              } catch {
                // Nothing to place the mark against.
              }
            })();
          }}
        />
        <MarkLayer
          path={doc.path}
          page={slotPage}
          revision={markRevision}
          selectedId={selectedMarkId ?? lostMarkId}
          onSelect={(id) => onSelectMark?.(id)}
          onRemove={(mark) => takeMarkOff(doc.path, mark, t, showToast)}
        />
        <FindingLayer
          path={doc.path}
          page={slotPage}
          revision={markRevision}
          selectedId={selectedFindingId}
          textLayerActive={state?.textLayerActive}
          onSelect={(id) => onSelectFinding?.(id)}
        />
        {doc.kind === "pdf" && <LinkLayer doc={doc} page={slotPage} textLayerActive={state?.textLayerActive} onOpen={askToOpenLink} onJump={handleLinkJump} />}
        {doc.annotations && doc.annotations.length > 0 && (
          <AnnotationLayer
            path={doc.path}
            page={slotPage}
            annotations={doc.annotations}
            stamp={doc.stamp ?? ""}
            onAskAboutAnnotation={onAskAboutSelection}
          />
        )}
        </>
      );
    },
    [
      doc,
      searchHit,
      live,
      liveQuery,
      citation,
      regionMode,
      altRegionActive,
      altDragSeed,
      pendingRegion,
      askedBoxes,
      markRevision,
      selectedMarkId,
      lostMarkId,
      selectedFindingId,
      onSelectFinding,
      onSelectMark,
      onAskAboutSelection,
      handleLinkJump,
      handleSearchFocusBox,
      keepRegion,
      showToast,
      t,
    ],
  );

  // The document's structure for the reader (47.0): Contents' tables and
  // definitions, and the margin's override chips. Built in idle time.
  const knowledge = useKnowledgeGraph(doc.path, doc.pages, doc.outline, doc.kind === "pdf");
  const sectionOverrides = knowledge ? overridesByAnchorPage(knowledge) : null;

  // The margin, one strip per mounted page. Its dots are the three things the
  // page carries beyond its own text — what the reader marked, what the
  // assistant concluded, and which answers talked about it. While the panel is
  // closed the strip is the column (20.0) and the entries carry their words.
  const renderGutter = useCallback(
    (slotPage: number, box: PageMarginBox) => (
      <>
        <PageGutter
          path={doc.path}
          page={slotPage}
          box={box}
          revision={markRevision}
          column={box.width > FRAME_PADDING}
          citations={citations}
          notes={notes}
          totalPages={totalPages}
          selectedMarkId={selectedMarkId}
          writeNoteOf={writeNoteOf}
          currentStamp={doc.stamp ?? ""}
          onCloseMark={() => onSelectMark?.(null)}
          onFollowUp={onAskAboutSelection}
          onSelectMark={(target, id) => {
            jumpWithHistory(target);
            onSelectMark?.(id);
          }}
          onSelectFinding={(id, target) => {
            jumpWithHistory(target);
            onSelectFinding?.(id);
          }}
          onRevealMessage={onRevealMessage}
        />
        {sectionOverrides?.has(slotPage) && (
          <OverrideChip
            overrides={sectionOverrides.get(slotPage)!}
            box={box}
            column={box.width > FRAME_PADDING}
            onJump={jumpWithHistory}
          />
        )}
      </>
    ),
    [
      sectionOverrides,
      doc.path,
      doc.stamp,
      markRevision,
      citations,
      notes,
      totalPages,
      selectedMarkId,
      jumpWithHistory,
      onAskAboutSelection,
      onSelectMark,
      onSelectFinding,
      onRevealMessage,
      writeNoteOf,
    ],
  );

  const canvasBody = (
    <>
      {regionMode && (
        <div className="float float-small region-mode-pill" role="status">
          {t("marks.regionPill")}
        </div>
      )}
      {indexHint &&
        (indexFailed ? (
          // A failed index always offers Retry (for vision_failed — often a
          // transient network error) alongside Settings when actionable. The
          // old settings-only branch hid Retry whenever onOpenAiSettings was
          // present, i.e. always in production.
          <div className="preview-index-badge-row" aria-live="polite">
            <div className="float float-small preview-index-badge">{indexHint}</div>
            {showRetryOnVisionFailed && (
              <Button variant="secondary" size="sm" className="preview-index-retry-btn" onClick={retryIndex}>
                {t("preview.retryIndex")}
              </Button>
            )}
            {indexHintActionable && onOpenAiSettings && (
              <Button variant="secondary" size="sm" className="preview-index-retry-btn" onClick={onOpenAiSettings}>
                {t("settings.title")}
              </Button>
            )}
          </div>
        ) : (
          <div className="float float-small preview-index-badge" aria-live="polite">
            {indexHint}
          </div>
        ))}
      {doc.kind === "pdf" ? (
        <PageScroller
          doc={doc}
          page={page}
          onPageChange={onPageChange}
          onRead={onRead}
          zoom={viewer.zoom}
          quality={viewer.quality}
          onScaleResolved={viewer.onScaleResolved}
          onPinchZoom={viewer.handlePinchZoom}
          scrollTarget={scrollTarget}
          marginColumn={noteColumn}
          asking={asking}
          containerRef={bindScroller}
          renderOverlays={renderOverlays}
          renderGutter={renderGutter}
        />
      ) : (
        <div className="pdf-scroller image-scroller preview-focusable" ref={bindScroller} tabIndex={0} role="document" aria-label={doc.name}>
          <ImagePage
            path={doc.path}
            stamp={doc.stamp ?? ""}
            name={doc.name}
            textLen={pageTextLen}
            zoom={viewer.zoom}
            onScaleResolved={viewer.onScaleResolved}
            renderOverlays={renderOverlays}
            scrollerRef={scrollerRef}
            scrollTarget={scrollTarget}
          />
        </div>
      )}
      {/* What the document is being read as, and the way to stop it (19.0).
          In the chrome rather than on a page: a sweep is the document's, and
          it outlives any one page being scrolled past. */}
      <ReadingLine path={doc.path} onReadRest={onReadRest} />
      {marginColumn && marginAsk && (
        <MarginAsk
          ask={marginAsk}
          path={doc.path}
          totalPages={totalPages}
          onJump={jumpWithHistory}
          onOpenAiSettings={onOpenAiSettings}
          onRevealMessage={onRevealMessage}
          onAnswer={setAsking}
        />
      )}
    </>
  );

  // The page's right-click menu (v34; the system's own since 47.0, `native-popup-menu.ts`):
  // the selection's actions on selected words, the page's own on the page. The selection
  // is taken when the menu opens, so the menu taking focus cannot lose it.
  /** What can be done with the mark under the pointer, as in its bar (60.0). */
  const markItems = (mark: Mark): PopupMenuItem[] => [
    ...MARK_COLORS.filter((color) => color !== (mark.color ?? "yellow")).map((color) => ({
      id: color,
      label: t(`marks.color.${color}`),
      run: () => setMarkColor(doc.path, mark.id, color),
    })),
    ...(doc.kind === "pdf" ? [{ id: "note", label: t("marks.note"), run: () => openNote(mark.id) }] : []),
    ...(mark.text ? [{ id: "copy", label: t("agent.copy"), run: () => void navigator.clipboard.writeText(joinBrokenWords(mark.text)).catch(() => showToast(t("toast.copyFailed"), "error")) }] : []),
    { id: "delete", label: t("marks.delete"), run: () => takeMarkOff(doc.path, mark, t, showToast) },
  ];

  const [fallbackMenu, setFallbackMenu] = useState<FallbackMenu | null>(null);
  const openContextMenu = (e: React.MouseEvent) => {
    if (e.shiftKey) return; // Shift+right-click: the webview's own menu, as an escape hatch.
    if ((e.target as HTMLElement | null)?.closest("input, textarea, [contenteditable], .gutter-note, .margin-ask-stack")) return;
    e.preventDefault();
    const sel = askSel;
    const markId = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-mark-id]")?.dataset.markId;
    const mark = !sel && markId ? getMarks(doc.path).find((m) => m.id === markId) : undefined;
    const items: PopupMenuItem[] = mark
      ? markItems(mark)
      : sel
      ? [
          ...(onAskAboutSelection ? [{ id: "ask", label: t("preview.askAboutSelection"), run: () => askAboutSelection(sel) }] : []),
          { id: "mark", label: t("marks.markSelection"), run: () => createSelectionMarks(sel) },
          {
            id: "copy",
            label: t("agent.copy"),
            accelerator: "CmdOrCtrl+C",
            run: () => copySelection(sel),
          },
          { id: "copy-cite", label: t("commands.copyCitation"), accelerator: "CmdOrCtrl+Shift+C", run: () => copySelectionCitation(sel) },
        ]
      : [
          ...(isWhole()
            ? [{ id: "copy", label: t("agent.copy"), accelerator: "CmdOrCtrl+C", run: () => void copyWhole().catch(() => showToast(t("toast.copyFailed"), "error")) }]
            : []),
          { id: "region", label: t("marks.regionMode"), run: () => setRegionMode(true) },
          { id: "fit-width", label: t("preview.fitWidth"), accelerator: "CmdOrCtrl+0", run: () => viewer.handleZoomChange("fit-width") },
          { id: "search", label: t("commands.searchDoc"), accelerator: "CmdOrCtrl+F", run: () => requestOpenDocSearch() },
        ];
    const at = { x: e.clientX, y: e.clientY };
    // The system's menu, else the webview's (47.1.0): the right-click is already taken.
    void popupMenu(items, at).then((shown) => {
      if (!shown) setFallbackMenu({ items, at });
    });
  };


  const toolbar = (
    <PreviewToolbar
      filename={doc.name}
      path={doc.path}
      page={doc.kind === "pdf" ? page : 1}
      totalPages={totalPages}
      pageLabels={doc.pageLabels}
      zoom={viewer.zoom}
      zoomScale={viewer.resolvedScale}
      onZoomChange={(next) => {
        viewer.handleZoomChange(next);
        // Back to reading (53.0): left on the zoom's button, Space opened its menu again.
        viewer.focusPreview();
      }}
      onPageChange={jumpWithHistory}
      onStepPage={turnPage}
      section={section?.title.trim() ?? null}
      canGoBack={viewer.canGoBack}
      backPage={viewer.backPage}
      onGoBack={viewer.goBack}
      canGoForward={viewer.canGoForward}
      forwardPage={viewer.forwardPage}
      onGoForward={viewer.goForward}
      thumbsVisible={thumbsVisible}
      onToggleThumbs={toggleThumbs}
      regionMode={regionMode}
      onToggleRegionMode={toggleRegion}
    />
  );

  const sectionSummaries = new Map((sectionMap ?? []).filter((s) => s.summary).map((s) => [s.from, s.summary]));
  // Derived together, so the two cannot disagree — see `sidebar-tabs.ts` for
  // the two-tabs-selected-at-once bug that is about.
  // Contents opens for a document with tables or definitions and no headings too (47.0).
  const catalogSize = knowledge ? knowledge.tables.length + knowledge.definitions.length : 0;
  const hasContents = outline.length > 0 || catalogSize > 0;
  const { showOutline } = sidebarTabState(sidebarTab, hasContents);
  const sidebarTabs = (
    <Tabs
      items={[
        { id: "pages", label: t("preview.pages") },
        // A document without a recovered outline disables this tab rather than
        // offering one that silently falls back to pages.
        { id: "outline", label: t("preview.outline"), disabled: !hasContents },
      ]}
      value={sidebarTab}
      onChange={setSidebarTab}
      panelIds={hasContents ? SIDEBAR_PANEL_IDS : { pages: SIDEBAR_PANEL_IDS.pages }}
    />
  );

  return (
    <div className="preview-panel preview-with-thumbs" data-narrow={narrow || undefined} ref={panelRef}>
      <DocumentSearch
        doc={doc}
        page={page}
        onLiveQuery={setLive}
        containerRef={panelRef}
        onJumpToPage={(target, query, matchOnPage) => {
          jumpWithHistory(target);
          setSearchHit(
            query ? { page: target, query, matchOnPage: matchOnPage ?? 0, nonce: Date.now() } : null,
          );
        }}
        onClearHighlight={() => setSearchHit(null)}
      />

      {/* Both sidebars stay mounted while the strip is open (42.x): switching
          tabs used to unmount the other one, so coming back to Pages lost its
          scroll position and painted every visible thumbnail again. A hidden
          <Activity> keeps the tree and its state, and pauses its effects. */}
      {doc.kind === "pdf" && (
        <SlidePane open={thumbsVisible} className="side-pane">
          {hasContents && (
            <Activity mode={showOutline ? "visible" : "hidden"}>
              <OutlineSidebar
                outline={outline}
                summaries={sectionSummaries}
                active={section ? outline.indexOf(section) : -1}
                pageLabels={doc.pageLabels}
                tabs={sidebarTabs}
                panelId={SIDEBAR_PANEL_IDS.outline}
                footer={
                  showOutline && knowledge ? (
                    <OutlineCatalog
                      tables={knowledge.tables}
                      definitions={knowledge.definitions}
                      pageLabels={doc.pageLabels}
                      onPageSelect={(target) => {
                        jumpWithHistory(target);
                        closeOverlaidThumbs();
                        viewer.focusPreview();
                      }}
                    />
                  ) : null
                }
                onSelect={(heading) => {
                  void jumpToSpot(heading, heading);
                  closeOverlaidThumbs();
                  viewer.focusPreview();
                }}
              />
            </Activity>
          )}
          <Activity mode={showOutline ? "hidden" : "visible"}>
            <ThumbnailSidebar
              path={doc.path}
              stamp={doc.stamp}
              totalPages={doc.totalPages}
              currentPage={page}
              pageLabels={doc.pageLabels}
              pageSizes={doc.initialPageSizes}
              tabs={sidebarTabs}
              panelId={SIDEBAR_PANEL_IDS.pages}
              onPageSelect={(target) => {
                jumpWithHistory(target);
                closeOverlaidThumbs();
              }}
            />
          </Activity>
        </SlidePane>
      )}
      {doc.kind === "pdf" && <SidebarEdge panelRef={panelRef} shown={thumbsVisible} />}

      <div className="preview-main">
        {toolbar}
        {notice}
        <div
          className="preview-canvas-wrap"
          onClick={viewer.focusPreview}
          onContextMenu={openContextMenu}
          onDoubleClick={(e) => {
            // Smart zoom (v34): double-click where there is no word to select — the margin,
            // a figure, the space between lines — or Alt+double-click anywhere, and the
            // page goes between fit width and the whole page. A double-click on a word
            // still selects the word.
            if (regionMode || !wantsSmartZoom(e)) return;
            window.getSelection()?.removeAllRanges();
            viewer.toggleFitPage();
          }}
          onPointerDownCapture={(e) => {
            closeOverlaidThumbs();
            if (e.altKey && e.button === 0 && !regionMode) {
              panelRef.current?.removeAttribute("data-alt-ready");
              setAltRegionActive(true);
              const slotEl = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-page]");
              const slotPage = slotEl ? Number(slotEl.dataset.page) : NaN;
              if (Number.isInteger(slotPage) && slotPage >= 1) {
                e.preventDefault();
                setAltDragSeed({
                  page: slotPage,
                  pointerId: e.pointerId,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  nonce: ++altSeedNonceRef.current,
                });
              }
            }
          }}
        >
          {canvasBody}
        </div>
      </div>
      {(askButton || markButton) && askSel && (
        <SelectionActions
          x={askSel.x}
          y={askSel.y}
          bottom={askSel.rect.top + askSel.rect.height}
          wide={askSel.rect.width}
          panelRef={panelRef}
          title={`${t("commands.copyCitation")} · ${modKey()}${shiftKey()}C`}
          aria-keyshortcuts="Meta+Shift+C Control+Shift+C"
        >
          {askButton}
          {markButton}
        </SelectionActions>
      )}
      {!askSel && pendingRegion && (
        <SelectionActions
          x={pendingRegion.x}
          y={pendingRegion.y}
          panelRef={panelRef}
          aria-busy={pendingRegion.reading}
        >
          {onAskAboutSelection && (
            <Button
              variant="ghost"
              size="md"
              className="ask-selection-btn"
              disabled={pendingRegion.reading}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const region = pendingRegion;
                pinActiveReaderSelectionForDraft({
                  path: doc.path,
                  page: region.page,
                  text: region.text,
                  kind: "region",
                  pdfRect: region.pdfRect,
                });
                setPendingRegion(null);
                const prompt = region.text.trim()
                  ? withQuote(joinBrokenWords(region.text), "")
                  : t("preview.askAboutRegion", { page: region.page });
                onAskAboutSelection(prompt);
              }}
            >
              {t("preview.askAboutSelection")}
            </Button>
          )}
          {/* Mark is silent; N opens the note on a PDF page. An image has no page gutter (Codex on #191). */}
          <Button
            variant="ghost"
            size="md"
            className="mark-selection-btn"
            disabled={pendingRegion.reading}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const region = pendingRegion;
              setPendingRegion(null);
              const id = keepRegion(region);
              // Silent, as a text Mark is (v34): N opens its note.
              if (id && doc.kind === "pdf") lastMarkRef.current = id;
            }}
          >
            {t("marks.markSelection")}
          </Button>
        </SelectionActions>
      )}

      <PopupMenuFallback menu={fallbackMenu} onClose={() => setFallbackMenu(null)} />
    </div>
  );
}

export const PreviewPane = memo(PreviewPaneInner);

/**
 * Isolated subscriber for hovered citation highlights (42.0). Keeping this
 * subscription inside each mounted page avoids invalidating `PreviewPane`'s
 * `renderOverlays` callback and re-rendering all `PageSlot`s on every hover.
 */
const HoverCitationHighlight = memo(function HoverCitationHighlight({
  path,
  page,
  textLayerActive,
}: {
  path: string;
  page: number;
  textLayerActive?: boolean;
}) {
  const hovered = useSyncExternalStore(subscribeHoveredHighlight, getHoveredHighlight);
  if (hovered?.kind !== "citation" || hovered.path !== path) return null;
  const rects =
    hovered.page === page
      ? hovered.rects
      : hovered.secondPage?.page === page
        ? hovered.secondPage.rects
        : null;
  if (!rects || rects.length === 0) return null;
  return <CitationHighlight path={path} page={page} rects={rects} textLayerActive={textLayerActive} />;
});

/** A double-click that asks for smart zoom rather than for a word (see `onDoubleClick`). */
export function wantsSmartZoom(e: { altKey: boolean; target: EventTarget | null }): boolean {
  const target = e.target instanceof Element ? e.target : null;
  if (!target || target.closest('button, a, input, textarea, [contenteditable], [role="menu"], .page-gutter-slot, .margin-ask-stack')) return false;
  if (e.altKey) return true;
  // A word is a span of the text layer; the layer's own box, the canvas and the gaps are not.
  return !target.closest(".pdf-text-layer span, .pdf-text-layer br");
}
