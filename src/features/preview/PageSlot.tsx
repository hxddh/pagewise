import { memo, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import {
  buildScaleKey,
  effectiveRenderQuality,
  getPageGeometry,
  isRasterHeavyPage,
  onDevicePixelRatioChange,
  onPaintInvalidated,
  renderPageToCanvas,
  retainPdfPage,
  renderTextLayer,
  tryApplyCachedPage,
  type TextLayerHandle,
} from "../../lib/pdf";
import { getPageTextLen, ocrStandsInForTextLayer } from "../../lib/doc-text";
import { labelForPage } from "../../lib/page-labels";
import { getCachedOcrWords } from "../../lib/ocr/ocr-service";
import { onOcrTextReplaced } from "../../lib/ocr/ocr-events";
import { hasNativeTextSpans, populateOcrTextLayer } from "../../lib/ocr/ocr-text-layer";
import type { LoadedDocument, PreviewQuality } from "../../lib/types";
import { noteFirstLayout, notePageShown } from "../../lib/first-view";
import { notePageDrawn } from "../../lib/invoke-cmd";
import { isBlurredByCap } from "../../lib/canvas-cap";
import { SharpArea } from "./SharpArea";
import { clickMarkUnder } from "./word-drag";

/**
 * Whether OCR has words for the page, re-read on each OCR replacement.
 *
 * `epoch` is not read; it is a parameter so the call depends on it. The OCR
 * cache is not React state, and the compiled component reuses a call's result
 * until an argument changes: without it a scan's text layer would wait for the
 * page to be scrolled away and back after OCR finished (42.x).
 */
function hasOcrWords(path: string, page: number, epoch: number): boolean {
  void epoch;
  return (getCachedOcrWords(path, page)?.length ?? 0) > 0;
}

/** A built text layer: pdf.js's spans, or OCR words laid out at a pixel size. */
interface BuiltTextLayer {
  handle: TextLayerHandle;
  /** The size OCR's words were placed at, when the layer is made of them. */
  ocr: { width: number; height: number } | null;
  /** The scale pdf.js's spans stand at. */
  at: number;
}

/** A paint cancelled under a page still on screen is tried again, this often in all. */
const MAX_PAINT_TRIES = 3;

/**
 * Cancelled with nothing newer to replace it: the document was dropped and
 * re-opened under this paint (a range read that failed, on a large file).
 * Counted as drawn, the page stayed blank until a zoom (v47.1 review P2-1).
 * Outside the component: a `throw` or a loop in its `try` costs it the compiler.
 */
async function paintUntilDrawn(isStale: () => boolean, paint: () => Promise<{ cancelled?: boolean }>): Promise<boolean> {
  for (let tries = 0; tries < MAX_PAINT_TRIES && !isStale(); tries += 1) {
    if (!(await paint()).cancelled) return true;
  }
  return false;
}

export interface PageSlotProps {
  doc: LoadedDocument;
  /** 1-based. */
  page: number;
  /** Absolute position and size within the scrolling column, in CSS px. */
  top: number;
  /** The page\'s centre, from the column\'s: 0 unless pages stand side by side. */
  shift?: number;
  width: number;
  height: number;
  scale: number;
  quality: PreviewQuality;
  /** True while the reader is scrolling fast; drops to a cheaper raster. */
  hurried: boolean;
  /** True during a pinch, or beside a pane that slides; what is drawn is stretched until settled. */
  pinching?: boolean;
  /** True when the slot intersects the visible viewport (vs off-screen overscan). */
  isVisible?: boolean;
  /** Container width, which is what a fit-width scale key is keyed on. */
  containerWidth: number;
  /**
   * The margin the column reserves, which a fit-width key names as well: the
   * scale it produced is what decides the bitmap's size.
   */
  reservedWidth: number;
  /** The zoom mode, for the same reason. */
  zoom: import("../../lib/zoom").ZoomMode;
  /**
   * Overlays for this page — highlights, marks, links, region select.
   *
   * Taken as one function for the whole document rather than a per-page
   * closure: a new closure on every scroll frame would make `memo` below a
   * decoration, and every mounted page would re-reconcile 60 times a second.
   */
  renderOverlays?: (page: number, state: { textLayerActive: boolean }) => React.ReactNode;
}

/**
 * One page in the scrolling column.
 *
 * Each page owns its canvas, its text layer and its overlays. In the
 * page-at-a-time viewer there was exactly one of each and they were positioned
 * against "the page"; with every page on one surface, "the page" is whichever
 * one the overlay belongs to, so the ownership moves down here.
 */
export const PageSlot = memo(function PageSlot({
  doc,
  page,
  top,
  shift = 0,
  width,
  height,
  scale,
  quality,
  hurried,
  pinching = false,
  isVisible = true,
  containerWidth,
  reservedWidth,
  zoom,
  renderOverlays,
}: PageSlotProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const pressRef = useRef<{ x: number; y: number } | null>(null);
  const [textLayerActive, setTextLayerActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  // Written only where `drawn` is set (it never goes back to false), so the
  // paint effect can ask without re-running when it flips (42.x: the render-
  // time copy of the state into the ref cost this component the compiler).
  const drawnRef = useRef(false);
  // Visibility only decides the queue lane of a paint that is starting; a page
  // scrolling into view must not restart one that is already under way.
  const paintPriority = useEffectEvent(() => (isVisible ? "high" : "low"));

  const path = doc.path;
  const stamp = doc.stamp ?? "";
  const textLen = getPageTextLen(path, page, doc.pages);
  const extracting = doc.extracting === true;
  // Bumped when this document's pages must be painted again: its baked PageWise annotations were hidden (v32).
  const [paintEpoch, setPaintEpoch] = useState(0);
  useEffect(() => onPaintInvalidated((p) => { if (p === path) setPaintEpoch((n) => n + 1); }), [path]);
  // A move to a screen of another pixel density paints again, at its resolution (v47 review §3.3-3).
  useEffect(() => onDevicePixelRatioChange(() => setPaintEpoch((n) => n + 1)), []);
  // pdf.js keeps a shown page's operator list and images until it is let go (v47 review §2.8).
  useEffect(() => retainPdfPage(path, page), [path, stamp, page]);

  // A scanned page is a photograph: rasterizing it crisply costs a lot and
  // shows nothing more. Scrolling fast is the same trade for a moment. While
  // the document's text is still being extracted, an empty page is unknown,
  // not a scan: drawing it as a scan meant drawing it twice (45.0, S3). The
  // effect depends on the answer, not on the text's length: a scan's OCR text
  // arriving used to start its first paint over, for the same picture (48.0).
  const raster = (!extracting && isRasterHeavyPage(textLen)) || hurried || pinching;
  const effective = effectiveRenderQuality(quality, raster);

  useEffect(() => {
    // While actively pinching an already-drawn page, CSS hardware-stretches the
    // existing canvas to 100%×100% at 120fps; crisp HiDPI rasterization runs
    // once the gesture settles (27.0).
    if (pinching && drawnRef.current) return;
    let cancelled = false;
    const isStale = () => cancelled;
    const scaleKey = buildScaleKey(zoom, containerWidth, scale, reservedWidth);

    void (async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      // A page already rasterized at this scale paints from cache without a
      // round trip, which is what keeps a fast scroll from flashing blank.
      const cacheHit = tryApplyCachedPage(path, page, scaleKey, effective, canvas);
      if (cacheHit) {
        drawnRef.current = true;
        setDrawn(true);
        setError(null);
      }
      try {
        if (!cacheHit) {
          const painted = await paintUntilDrawn(isStale, () =>
            renderPageToCanvas(path, page, canvas, scale, paintPriority(), effective, scaleKey, isStale),
          );
          if (isStale()) return;
          if (!painted) {
            setError(t("preview.renderFailed"));
            return;
          }
          drawnRef.current = true;
          setDrawn(true);
          noteFirstLayout();
          notePageDrawn();
        }
        notePageShown();
        setError(null);
      } catch (e) {
        if (!isStale()) setError(e instanceof Error ? e.message : t("preview.renderFailed"));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [path, stamp, page, scale, effective, pinching, zoom, containerWidth, reservedWidth, t, paintEpoch]);

  const [ocrEpoch, setOcrEpoch] = useState(0);
  useEffect(() => {
    return onOcrTextReplaced((changedPath) => {
      if (changedPath === path) setOcrEpoch((n) => n + 1);
    });
  }, [path]);

  // pdf.js builds the layer from the page itself, so it need not wait for the whole document's
  // extraction (45.0, S3); a page that turns out to have no text then drops its empty layer.
  // A fast scroll or a pinch puts off starting a layer, and never takes down one that is there (53.0): the
  // selection lives in its words, and Page Down or a zoom step used to lose it.
  const [settled, setSettled] = useState(false);
  if (!settled && drawn && !hurried && !pinching) setSettled(true);
  const ocrRead = hasOcrWords(path, page, ocrEpoch);
  const wantTextLayer = settled && (textLen > 0 || extracting || ocrRead);

  // The text layer is built once per page and re-fitted on zoom (42.x). It
  // used to be keyed on `scale`, `width` and `height`, so every zoom step
  // cleared and re-measured every span of every mounted page; pdf.js 6 lays its
  // spans out against one CSS factor, and `TextLayerHandle.update` moves that.
  const builtLayerRef = useRef<BuiltTextLayer | null>(null);

  // Fit the built layer to the current size: called on a size change, and by
  // a build that finishes after one. OCR words are placed in pixels, so on a scan
  // the layer is scaled whole: laid out again, it lost the selection in it (53.0).
  const fitTextLayer = useEffectEvent(() => {
    const built = builtLayerRef.current;
    const container = textLayerRef.current;
    if (!built || !container) return;
    const { ocr } = built;
    if (ocr) container.style.transform = `scale(${width / ocr.width}, ${height / ocr.height})`;
    // On its way the layer is drawn larger or smaller whole (58.0): each new factor lays out every word anew.
    else if (pinching) container.style.scale = String(scale / built.at);
    else {
      container.style.scale = "";
      if (built.at !== scale) built.handle.update(scale);
      built.at = scale;
    }
  });

  // The size the layer is built at; a zoom while it builds is caught by the
  // `fitTextLayer` the build ends with.
  const layoutNow = useEffectEvent(() => ({ scale, width, height }));

  useEffect(() => {
    if (!wantTextLayer) {
      setTextLayerActive(false);
      return;
    }
    const container = textLayerRef.current;
    if (!container) return;
    let cancelled = false;
    let built: BuiltTextLayer | null = null;
    void (async () => {
      try {
        const at = layoutNow().scale;
        const handle = await renderTextLayer(path, page, at, container, () => cancelled);
        if (cancelled) {
          handle.dispose();
          return;
        }
        built = { handle, ocr: null, at };
        // A stamp-only layer ("Page 3 of 10") on a scan does not count as text.
        const overNative = ocrStandsInForTextLayer(path, page);
        if (overNative || !hasNativeTextSpans(container)) {
          const ocrWords = getCachedOcrWords(path, page);
          if (ocrWords && ocrWords.length > 0 && !cancelled) {
            let geometry: Awaited<ReturnType<typeof getPageGeometry>> | undefined;
            try {
              geometry = await getPageGeometry(path, page);
            } catch {
              // Fallback to coordinate inference if geometry cannot be fetched.
            }
            if (!cancelled) {
              const { width: w, height: h } = layoutNow();
              container.lang = ""; // these words are measured in no language (53.0)
              if (populateOcrTextLayer(container, ocrWords, w, h, { geometry, overNative }) > 0) built.ocr = { width: w, height: h };
            }
          }
        }
        if (cancelled) return;
        builtLayerRef.current = built;
        fitTextLayer();
        setTextLayerActive(true);
      } catch {
        // A page reads fine without a selectable text layer.
      }
    })();
    return () => {
      cancelled = true;
      built?.handle.dispose();
      container.style.scale = "";
      if (built?.ocr) container.style.transform = "";
      if (builtLayerRef.current === built) builtLayerRef.current = null;
    };
  }, [wantTextLayer, path, stamp, page, ocrEpoch, ocrRead]);

  // Before the frame is drawn (56.0): the words move with the page, not a frame after it.
  useLayoutEffect(() => {
    fitTextLayer();
  }, [scale, width, height, pinching]);

  const printed = labelForPage(doc.pageLabels ?? null, page);

  return (
    <div
      className="pdf-page-slot"
      style={{ top, width, height, left: shift ? `calc(50% + ${shift}px)` : undefined }}
      data-page={page}
      aria-label={t("preview.pageHit", { page })}
    >
      <div
        className="pdf-page-clip"
        onPointerDown={(e) => (pressRef.current = { x: e.clientX, y: e.clientY })}
        onClick={(e) => {
          const onWords = e.target instanceof Element && e.target.closest(".pdf-text-layer");
          if (onWords) clickMarkUnder(e.currentTarget, pressRef.current, e);
        }}
      >
        <canvas
          ref={canvasRef}
          className="preview-canvas"
        />
        {drawn && isVisible && isBlurredByCap(width, height) && (
          <SharpArea path={path} page={page} scale={scale} width={width} height={height} quality={effective} epoch={paintEpoch} />
        )}
        <div
          ref={textLayerRef}
          className={`pdf-text-layer${textLayerActive ? " pdf-text-layer-active" : ""}`}
          aria-hidden={!textLayerActive}
        />
        {renderOverlays?.(page, { textLayerActive })}
        {error && <div className="pdf-page-error">{error}</div>}
      </div>
      <span className="pdf-page-number" aria-hidden>
        {printed ? `${printed} · ${page}` : page}
      </span>
    </div>
  );
});
