import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getPageGeometry } from "../../lib/pdf";
import { getCachedOcrWords } from "../../lib/ocr/ocr-service";
import { onOcrTextReplaced } from "../../lib/ocr/ocr-events";
import { populateOcrTextLayer } from "../../lib/ocr/ocr-text-layer";
import type { ZoomMode } from "../../lib/zoom";

interface ImagePageProps {
  path: string;
  name: string;
  /** Changes when the image's recognised text does, so the word layer is laid again. */
  textLen: number;
  zoom: ZoomMode;
  onScaleResolved: (scale: number) => void;
  renderOverlays: (page: number) => ReactNode;
}

/**
 * A standalone image as page 1 (v31.1): the same slot a PDF page has, so the
 * selection, the search and citation highlights and the region tools find it,
 * and a layer of the words OCR read on it, laid in its own pixel frame.
 * A numeric zoom is a share of the image's own pixels; the fit modes fit it.
 */
export function ImagePage({ path, name, textLen, zoom, onScaleResolved, renderOverlays }: ImagePageProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number; natural: number } | null>(null);
  const [ocrEpoch, setOcrEpoch] = useState(0);

  useEffect(() => onOcrTextReplaced((p) => p === path && setOcrEpoch((n) => n + 1)), [path]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    const measure = () => {
      if (!(img.clientWidth > 0 && img.naturalWidth > 0)) return;
      setSize({ w: img.clientWidth, h: img.clientHeight, natural: img.naturalWidth });
      onScaleResolved(img.clientWidth / img.naturalWidth);
    };
    img.addEventListener("load", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(img);
    measure();
    return () => {
      img.removeEventListener("load", measure);
      observer?.disconnect();
    };
  }, [path, onScaleResolved]);

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || !size) return;
    let live = true;
    void getPageGeometry(path, 1).then(
      (geometry) => live && populateOcrTextLayer(layer, getCachedOcrWords(path, 1), size.w, size.h, { geometry }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [path, size, textLen, ocrEpoch]);

  const width =
    typeof zoom === "number" ? (size?.natural ? size.natural * zoom : undefined) : zoom === "fit-page" ? undefined : "100%";
  return (
    <div className="pdf-page-slot image-page" data-page={1} style={{ width }}>
      <img
        ref={imgRef}
        src={convertFileSrc(path)}
        alt={name}
        className="preview-image"
        style={width === undefined ? undefined : { width: "100%", maxWidth: "none", maxHeight: "none" }}
      />
      <div className="pdf-page-clip">
        <div ref={layerRef} className="pdf-text-layer pdf-text-layer-active" />
        {renderOverlays(1)}
      </div>
    </div>
  );
}
