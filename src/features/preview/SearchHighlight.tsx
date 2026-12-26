import { useEffect, useEffectEvent, useState } from "react";
import { getPageGeometry } from "../../lib/pdf";
import { pageRuns } from "../../lib/finding-anchors";
import { highlightOccurrences, type HighlightBox, type HighlightOccurrence } from "./search-highlight";

interface SearchHighlightProps {
  path: string;
  page: number;
  /** The query the reader jumped here for. Empty means nothing to show. */
  query: string;
  /** 0-based index of the currently focused match on this page; -1 when none is (lit while typing). */
  focusIndex?: number;
  textLayerActive?: boolean;
  /** Reports the focused match's normalized box so the scroller can bring it into view. */
  onFocusBox?: (box: HighlightBox) => void;
}

const NOTHING = { items: [], words: "" };

export function SearchHighlight({
  path,
  page,
  query,
  focusIndex = 0,
  textLayerActive = false,
  onFocusBox,
}: SearchHighlightProps) {
  const [{ items, words }, setFound] = useState<{ items: HighlightOccurrence[]; words: string }>(NOTHING);

  useEffect(() => {
    if (!query) {
      setFound(NOTHING);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [runs, geometry] = await Promise.all([pageRuns(path, page), getPageGeometry(path, page)]);
        if (cancelled) return;
        const layer = document.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"] .pdf-text-layer-active`);
        setFound({ items: highlightOccurrences(runs.items, query, geometry, layer), words: `${path} ${page} ${query}` });
      } catch {
        // Highlighting is an aid, not the navigation itself — the jump already
        // happened, so a failure here leaves the page as it was.
        if (!cancelled) setFound(NOTHING);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, page, query, textLayerActive]);

  const maxOccurrence = items.length > 0 ? items[items.length - 1]!.occurrence : -1;
  const clampedFocus = maxOccurrence >= 0 && focusIndex >= 0 ? Math.min(Math.max(0, focusIndex), maxOccurrence) : -1;
  const focusedItem = clampedFocus >= 0 ? items.find((it) => it.occurrence === clampedFocus) : undefined;

  // Not when the same hit is only measured again (54.0): a zoom lays the words out anew, and would jump back to it.
  const report = useEffectEvent(() => {
    if (focusedItem) onFocusBox?.(focusedItem.box);
  });
  useEffect(() => report(), [words, clampedFocus, onFocusBox]);

  if (items.length === 0) return null;

  return (
    <div className="search-highlight-layer" aria-hidden>
      {items.map(({ box, occurrence }, i) => (
        <span
          key={`${box.left}-${box.top}-${i}`}
          className={`search-highlight${occurrence === clampedFocus ? " search-highlight-focus" : ""}`}
          style={{
            left: `${box.left * 100}%`,
            top: `${box.top * 100}%`,
            width: `${box.width * 100}%`,
            height: `${box.height * 100}%`,
          }}
        />
      ))}
    </div>
  );
}
