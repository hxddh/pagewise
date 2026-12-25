import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { getPageGeometry, imageSrc } from "../../lib/pdf";
import { getCachedOcrWords } from "../../lib/ocr/ocr-service";
import { onOcrTextReplaced } from "../../lib/ocr/ocr-events";
import { populateOcrTextLayer } from "../../lib/ocr/ocr-text-layer";
import type { ZoomMode } from "../../lib/zoom";
import type { SubPageScrollTarget } from "./PageScroller";

interface ImagePageProps {
  path: string;
  stamp: string; // the file's version: a reloaded image is fetched and laid out again
  name: string;
  /** Changes when the image's recognised text does, so the word layer is laid again. */
  textLen: number;
  zoom: ZoomMode;
  onScaleResolved: (scale: number) => void;
  renderOverlays: (page: number) => ReactNode;
  /** What the fit modes fit and a search hit scrolls (Codex on #187). */
  scrollerRef: RefObject<HTMLElement | null>;
  scrollTarget?: SubPageScrollTarget | null;
}

type Size = { w: number; h: number };

/** The image's width: a numeric zoom is a share of its pixels; the fit modes fit the scroller's inner box. */
export function imageWidth(zoom: ZoomMode, natural: Size, box: Size | null): number | null {
  if (typeof zoom === "number") return natural.w * zoom;
  if (!box || box.w <= 0) return null;
  return zoom === "fit-page" && box.h > 0 ? Math.min(box.w, (box.h * natural.w) / natural.h) : box.w;
}

/**
 * A standalone image as page 1 (v31.1): the same slot a PDF page has, so the
 * selection, the search and citation highlights and the region tools find it,
 * and a layer of the words OCR read on it, laid in its own pixel frame.
 */
export function ImagePage({ path, stamp, name, textLen, zoom, onScaleResolved, renderOverlays, scrollerRef, scrollTarget }: ImagePageProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [ocrEpoch, setOcrEpoch] = useState(0);

  useEffect(() => onOcrTextReplaced((p) => p === path && setOcrEpoch((n) => n + 1)), [path]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    const loaded = () => img.naturalWidth > 0 && setNatural({ w: img.naturalWidth, h: img.naturalHeight || img.naturalWidth });
    img.addEventListener("load", loaded);
    loaded();
    return () => img.removeEventListener("load", loaded);
  }, [path]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const measure = () => {
      const cs = getComputedStyle(scroller);
      const pad = (a: string, b: string) => (parseFloat(a) || 0) + (parseFloat(b) || 0);
      setBox({ w: scroller.clientWidth - pad(cs.paddingLeft, cs.paddingRight), h: scroller.clientHeight - pad(cs.paddingTop, cs.paddingBottom) });
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    measure();
    return () => observer?.disconnect();
  }, [scrollerRef, path, natural]);

  const width = natural ? imageWidth(zoom, natural, box) : null;
  const height = width !== null && natural ? (width * natural.h) / natural.w : null;

  useEffect(() => {
    if (width !== null && natural) onScaleResolved(width / natural.w);
  }, [width, natural, onScaleResolved]);

  // Laid at the image's own size and scaled with it: laid again at each zoom, it lost the selection in it (53.0).
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || !natural) return;
    let live = true;
    void getPageGeometry(path, 1).then(
      (geometry) => live && populateOcrTextLayer(layer, getCachedOcrWords(path, 1), natural.w, natural.h, { geometry }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [path, stamp, natural, textLen, ocrEpoch]);

  // A search hit or a followed citation below the fold is brought into view, as PageScroller does for a PDF page.
  useEffect(() => {
    const scroller = scrollerRef.current;
    const slot = slotRef.current;
    if (!scrollTarget || !scroller || !slot) return;
    const top = slot.offsetTop + scrollTarget.topFraction * slot.offsetHeight;
    const boxH = scrollTarget.heightFraction * slot.offsetHeight;
    if (top < scroller.scrollTop || top + boxH > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTo({ top: Math.max(0, top - (scroller.clientHeight - boxH) / 3) });
    }
  }, [scrollTarget, scrollerRef]);

  return (
    <div ref={slotRef} className="pdf-page-slot image-page" data-page={1} style={width === null ? undefined : { width, height: height ?? undefined }}>
      <img ref={imgRef} src={imageSrc(path, stamp)} alt={name} className="preview-image" />
      <div className="pdf-page-clip">
        {/* No language: OCR's words are measured in none, as a page's text layer is (53.0). */}
        <div
          ref={layerRef}
          lang=""
          className="pdf-text-layer pdf-text-layer-active"
          style={width !== null && natural ? { transform: `scale(${width / natural.w})` } : undefined}
        />
        {renderOverlays(1)}
      </div>
    </div>
  );
}
