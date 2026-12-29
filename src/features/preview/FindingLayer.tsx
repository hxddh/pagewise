import { useEffect, useState, useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { getHoveredHighlight, subscribeHoveredHighlight } from "../../lib/hover-highlight";
import { getPageGeometry } from "../../lib/pdf";
import { findingsOnPage, isSuperseded, getFindings, type Finding } from "../../lib/finding-store";
import { plainWords } from "../../lib/plain-formula";
import { placeFinding, type FindingAnchor } from "../../lib/finding-anchors";
import { quoteBoxes, type HighlightBox } from "./search-highlight";
import { activeTextLayer } from "./text-layer";

interface FindingLayerProps {
  path: string;
  page: number;
  /** Bumped by the owner when the record changes, so the layer re-places it. */
  revision: number;
  selectedId: string | null;
  textLayerActive?: boolean;
  onSelect: (id: string | null) => void;
}

interface PlacedFinding {
  finding: Finding;
  boxes: HighlightBox[];
  /** The words are here, but the claim states a number they do not (15.0). */
  doubted: boolean;
}

/**
 * What the assistant worked out, drawn beside the text it came from.
 *
 * `RecordPanel` said this could not be done — "the 9.0 design promised findings
 * drawn beside the text they came from. They cannot be: a finding is anchored
 * to page numbers, not to a rectangle, because the assistant reads page text
 * and has no coordinates." All of that is still true. What changed is that the
 * assistant does not have to supply the rectangle: it supplies the wording, and
 * `placeFinding` looks the wording up in the page's own text runs. The anchor
 * is derived from the document, not asserted by the model.
 *
 * A finding that cannot be placed draws nothing here. It is not silently
 * dropped — the record panel shows it as a claim whose evidence is not on the
 * page it cites, which is the more important half of this feature.
 *
 * THIRD INK, DELIBERATELY. Yellow is the reader's highlighter, teal is a note
 * somebody else left in the file, and this is neither: it is what the assistant
 * concluded. A reader who cannot tell the three apart will eventually answer
 * for a claim they never made and never checked — the same argument
 * `--annotation` was added under, applied to the one remaining author.
 *
 * `page_text_items` reports bottom-left origin, so these go through
 * `quoteBoxes`. The reader's own marks are top-left and need
 * `topLeftRectToBox`; the two have the same signature and 9.2.3 is what
 * confusing them cost.
 */
export function FindingLayer({ path, page, revision, selectedId, textLayerActive = false, onSelect }: FindingLayerProps) {
  const { t } = useI18n();
  const [placed, setPlaced] = useState<PlacedFinding[]>([]);
  const hovered = useSyncExternalStore(subscribeHoveredHighlight, getHoveredHighlight);
  const hoveredFindingId =
    hovered?.kind === "finding" && hovered.path === path ? hovered.id : null;

  useEffect(() => {
    const all = getFindings(path);
    const onPage = findingsOnPage(path, page).filter(
      // Struck by the reader, or replaced by a later claim. Both stay listed in
      // the record, where the history is the point; neither is drawn on the
      // page as though it still stood.
      (f) => !f.struck && !isSuperseded(all, f.id),
    );
    if (onPage.length === 0) {
      setPlaced([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const geometry = await getPageGeometry(path, page);
        if (cancelled) return;
        const out: PlacedFinding[] = [];
        for (const finding of onPage) {
          const placement = await placeFinding(path, finding);
          if (cancelled) return;
          if (placement.status !== "located" && placement.status !== "mismatch") continue;
          const anchor: FindingAnchor = placement.anchor;
          // Located on one of the finding's pages — but not necessarily this
          // one, when a claim cites several. Only the page carrying the words
          // draws them.
          const rects = anchor.page === page ? anchor.rects : anchor.secondPage?.page === page ? anchor.secondPage.rects : [];
          if (rects.length > 0) {
            out.push({ finding, boxes: quoteBoxes(rects, geometry, activeTextLayer(page)), doubted: placement.status === "mismatch" });
          }
        }
        if (!cancelled) setPlaced(out);
      } catch {
        // The page reads fine without the record drawn on it.
        if (!cancelled) setPlaced([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, page, revision, textLayerActive]);

  if (placed.length === 0) return null;

  return (
    <div className="pdf-finding-layer">
      {placed.map(({ finding, boxes, doubted }) =>
        boxes.map((box, i) => (
          // raw-button: a hit area positioned over the page at the coordinates
          // the finding's own wording was located at
          <button
            key={`${finding.id}-${i}`}
            type="button"
            className={`pdf-finding${doubted ? " pdf-finding-doubted" : ""}${finding.id === selectedId ? " pdf-finding-selected" : ""}${finding.id === hoveredFindingId ? " pdf-finding-hovered" : ""}`}
            title={plainWords(finding.claim)}
            aria-label={t("record.onPage", { claim: plainWords(finding.claim) })}
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(finding.id === selectedId ? null : finding.id);
            }}
          />
        )),
      )}
    </div>
  );
}
