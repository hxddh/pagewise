import { useEffect, useRef } from "react";
import { areaToDraw, clipToPage, covers, type PageArea } from "../../lib/canvas-cap";
import { renderPageArea } from "../../lib/pdf";
import type { PreviewQuality } from "../../lib/types";

/** Scrolling stands still this long before the piece under it is drawn. */
const STILL_MS = 120;

function letGo(piece: Element | null): void {
  const canvas = piece?.querySelector("canvas");
  // WebKit keeps a dropped canvas's memory until it is collected, unless it is emptied.
  if (canvas) canvas.width = canvas.height = 0;
  piece?.remove();
}

/** Where the piece is, as parts of the page: a zoom takes it along until it is drawn again. */
function place(piece: HTMLElement, area: PageArea, size: { width: number; height: number }): void {
  piece.style.left = `${(area.left / size.width) * 100}%`;
  piece.style.top = `${(area.top / size.height) * 100}%`;
  piece.style.width = `${(area.width / size.width) * 100}%`;
  piece.style.height = `${(area.height / size.height) * 100}%`;
}

/**
 * The part of a very large page that is on screen, drawn sharp over the page's own canvas (56.0).
 *
 * A single page of 14,000 pt, or any page at 400% on a 2× screen, would need more pixels than a canvas may hold; it is
 * drawn with fewer and stretched, and its words were blurred. One piece at a time, of what is seen and a little more.
 */
export function SharpArea({
  path,
  page,
  scale,
  width,
  height,
  quality,
  epoch,
}: {
  path: string;
  page: number;
  scale: number;
  width: number;
  height: number;
  quality: PreviewQuality;
  /** Changes when the page must be drawn again. */
  epoch: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const view = host?.closest(".pdf-scroller");
    if (!host || !view) return;
    const size = { width, height };
    let drawn: PageArea | null = null;
    let run: { area: PageArea; stop: AbortController } | null = null;
    let timer = 0;
    const look = () => {
      const at = host.getBoundingClientRect();
      const v = view.getBoundingClientRect();
      const seen = clipToPage({ left: v.left - at.left, top: v.top - at.top, width: v.width, height: v.height }, size);
      if (seen && run && covers(run.area, seen)) return;
      run?.stop.abort();
      run = null;
      if (!seen || (drawn && covers(drawn, seen))) return;
      const mine = { area: areaToDraw(seen, size), stop: new AbortController() };
      run = mine;
      const piece = document.createElement("div");
      piece.className = "pdf-sharp-area";
      const canvas = piece.appendChild(document.createElement("canvas"));
      canvas.className = "preview-canvas";
      place(piece, mine.area, size);
      void renderPageArea(path, page, canvas, scale, size, mine.area, quality, mine.stop.signal)
        .catch(() => false) // the page's own canvas is under it
        .then((done) => {
          if (run === mine) run = null;
          if (!done || mine.stop.signal.aborted) return letGo(piece);
          const before = host.firstElementChild;
          host.append(piece);
          letGo(before);
          drawn = mine.area;
        });
    };
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(look, STILL_MS);
    };
    soon();
    view.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    return () => {
      window.clearTimeout(timer);
      run?.stop.abort();
      view.removeEventListener("scroll", soon);
      window.removeEventListener("resize", soon);
    };
  }, [path, page, scale, width, height, quality, epoch]);

  useEffect(() => {
    const host = hostRef.current;
    return () => letGo(host?.firstElementChild ?? null);
  }, []);

  return <div ref={hostRef} className="pdf-sharp-areas" aria-hidden />;
}
