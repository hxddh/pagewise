import { useEffect, useState, useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { getHoveredHighlight, subscribeHoveredHighlight } from "../../lib/hover-highlight";
import { docCache } from "../../lib/doc-cache";
import { getPageGeometry } from "../../lib/pdf";
import { marksOnPage, type Mark } from "../../lib/mark-store";
import { joinedLines } from "../../lib/quote-rect";
import { topLeftRectToBox, type HighlightBox } from "./search-highlight";

interface MarkLayerProps {
  path: string;
  page: number;
  /** Bumped by the owner when marks change, so the layer re-places them. */
  revision: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Delete, on a mark the keyboard is at (60.0). */
  onRemove?: (mark: Mark) => void;
}

interface PlacedMark {
  mark: Mark;
  boxes: HighlightBox[];
}

/**
 * Draw the reader's marks over the page.
 *
 * Same shape as `LinkLayer` and `SearchHighlight` — rectangles go through the
 * viewport transform and come out as fractions of the page, so zoom, window
 * size and device pixel ratio need no recomputation — but NOT the same origin.
 * A mark is stored measured from the page's top edge, because that is what
 * `extract_region` takes; links and text runs come from Rust measured from the
 * bottom. Sending a mark through the bottom-left conversion drew every one of
 * them mirrored about the middle of the page.
 */
export function MarkLayer({ path, page, revision, selectedId, onSelect, onRemove }: MarkLayerProps) {
  const { t } = useI18n();
  const [placed, setPlaced] = useState<PlacedMark[]>([]);
  const hovered = useSyncExternalStore(subscribeHoveredHighlight, getHoveredHighlight);
  const hoveredMarkId = hovered?.kind === "mark" && hovered.path === path ? hovered.id : null;

  useEffect(() => {
    const onPage = marksOnPage(path, page);
    if (onPage.length === 0) {
      setPlaced([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const geometry = await getPageGeometry(path, page);
        if (cancelled) return;
        setPlaced(
          onPage.map((mark) => ({
            mark,
            boxes: joinedLines(mark.rects).map((rect) => topLeftRectToBox(rect, geometry)),
          })),
        );
      } catch {
        // The page still reads fine without its marks drawn.
        if (!cancelled) setPlaced([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, page, revision]);

  if (placed.length === 0) return null;
  const stamp = docCache.get(path)?.stamp;

  return (
    <div className="pdf-mark-layer">
      {placed.map(({ mark, boxes }) => {
        // Its words were not surely found in this version (55.0): an empty outline where they were, not ink over others.
        const lost = Boolean(stamp && mark.stamp && mark.stamp !== stamp);
        return boxes.map((box, i) => (
          // raw-button: a hit area positioned over the page at the mark's own PDF coordinates
          <button
            key={`${mark.id}-${i}`}
            type="button"
            data-mark-id={mark.id}
            // A region mark is an outline, not a wash: filling it would hide
            // the figure the reader boxed in order to see it.
            className={`pdf-mark ${lost ? "pdf-mark-unplaced" : `pdf-mark-${mark.kind ?? "text"} pdf-mark-color-${mark.color ?? "yellow"}`}${
              mark.note && !lost ? " pdf-mark-noted" : ""
            }${mark.origin === "assistant" ? " pdf-mark-assistant" : ""}${mark.id === selectedId ? " pdf-mark-selected" : ""}${
              mark.id === hoveredMarkId ? " pdf-mark-hovered" : ""
            }`}
            title={lost ? [t("marks.staleMark"), mark.text, mark.note].filter(Boolean).join("\n") : mark.note || mark.text}
            aria-label={
              mark.note
                ? t("marks.markWithNote", { note: mark.note })
                : t("marks.markPlain", { text: mark.text.slice(0, 80) })
            }
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
            onClick={(e) => {
              // The text layer below owns selection; a click meant for a mark
              // should not also start one.
              e.stopPropagation();
              onSelect(mark.id === selectedId ? null : mark.id);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Delete" && e.key !== "Backspace") return;
              e.preventDefault();
              onRemove?.(mark);
            }}
          />
        ));
      })}
    </div>
  );
}
