import { useEffect, useEffectEvent, type RefObject } from "react";
import { answerReadingPlace } from "../../lib/reading-place";
import type { ReaderPlace } from "./usePdfViewer";

const SETTLED_MS = 800;

/** Says where on `page` the top of the view is once the scroll has stopped (54.0), so the document reopens at the line. */
export function useReadingPlace(panelRef: RefObject<HTMLElement | null>, page: number, onReadTo?: (place: ReaderPlace) => void): void {
  const placeNow = useEffectEvent((): ReaderPlace | null => {
    const scroller = panelRef.current?.querySelector<HTMLElement>(".pdf-scroller");
    const slot = scroller?.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"]`);
    if (!scroller || !slot || slot.offsetHeight <= 0) return null;
    // Below 0 when the page before still shows above it.
    const topFraction = (scroller.scrollTop - slot.offsetTop) / slot.offsetHeight;
    return { page, topFraction: Math.min(1, Math.max(-1, topFraction)) };
  });
  const report = useEffectEvent(() => {
    const place = placeNow();
    if (place) onReadTo?.(place);
  });
  // Closed, or another document opened, before the scroll has settled (55.0).
  useEffect(() => answerReadingPlace(() => placeNow()), []);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let timer = 0;
    const onScroll = (e: Event) => {
      if (!(e.target instanceof HTMLElement) || !e.target.classList.contains("pdf-scroller")) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => report(), SETTLED_MS);
    };
    // Captured: a scroll event does not bubble.
    panel.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      window.clearTimeout(timer);
      panel.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [panelRef]);
}
