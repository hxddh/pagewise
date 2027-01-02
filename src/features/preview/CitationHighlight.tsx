import { useEffect, useState } from "react";
import { getPageGeometry } from "../../lib/pdf";
import type { QuoteRect } from "../../lib/types";
import { onTheirLines, quoteBoxes, type HighlightBox } from "./search-highlight";
import { activeTextLayer } from "./text-layer";

/** A citation the reader followed from an answer: where on the page its words are. */
export interface RevealedCitation {
  page: number;
  /** Bottom-left origin, as `page_text_items` reports them. */
  rects: QuoteRect[];
  /** Continuation rectangles on `page + 1` when a quote spans a page break (29.0). */
  secondPage?: { page: number; rects: QuoteRect[] };
  /** Distinguishes two clicks on the same citation, so the second one re-lights it. */
  nonce: number;
  /** The assistant's mark on these words, when `show` left one (56.0). */
  markId?: string;
}

/**
 * Light up the words an answer quoted, on the page it cited.
 *
 * `quoteBoxes`, not `topLeftRectToBox`: these rectangles came from
 * `page_text_items`, which is bottom-left — 9.2.3 is what confusing the two
 * costs.
 */
export function CitationHighlight({
  path,
  page,
  rects,
  textLayerActive = false,
}: {
  path: string;
  page: number;
  rects: QuoteRect[];
  textLayerActive?: boolean;
}) {
  const [boxes, setBoxes] = useState<HighlightBox[]>([]);

  useEffect(() => {
    let cancelled = false;
    void getPageGeometry(path, page).then(
      (geometry) => !cancelled && setBoxes(onTheirLines(quoteBoxes(rects, geometry, activeTextLayer(page)), activeTextLayer(page))),
      () => !cancelled && setBoxes([]),
    );
    return () => {
      cancelled = true;
    };
  }, [path, page, rects, textLayerActive]);

  if (boxes.length === 0) return null;
  return (
    <div className="citation-highlight-layer" aria-hidden>
      {boxes.map((box, i) => (
        <span
          key={`${box.left}-${box.top}-${i}`}
          className="citation-highlight"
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
