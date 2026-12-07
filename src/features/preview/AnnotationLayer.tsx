import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useOptionalToast } from "../../hooks/useToast";
import { addFinding } from "../../lib/finding-store";
import { getPageGeometry } from "../../lib/pdf";
import type { DocAnnotation } from "../../lib/pdf-annotations";
import { AnchoredMenu } from "../../components/AnchoredMenu";
import { ListRow } from "../../components/ui/ListRow";
import { pdfRectToBox, type HighlightBox } from "./search-highlight";

interface AnnotationLayerProps {
  path: string;
  page: number;
  annotations: readonly DocAnnotation[];
  stamp?: string;
  onAskAboutAnnotation?: (prompt: string) => void;
}

interface PlacedAnnotation {
  note: DocAnnotation;
  box: HighlightBox;
}

/**
 * Notes somebody else already wrote on this page.
 *
 * Deliberately not the same thing as the reader's own marks, and deliberately
 * not drawn like them. A mark is what you did; this is what the person who sent
 * you the file did, and a reader who cannot tell the two apart will eventually
 * answer for a claim they never made. `MarkLayer` fills; this outlines, with a
 * corner tab where a note has words on it.
 *
 * `rect` here is bottom-left origin — the convention links and text runs use —
 * so it goes through `pdfRectToBox`. The reader's own marks are stored top-left
 * and need `topLeftRectToBox` instead. The two functions have the same
 * signature and the same return type, so picking the wrong one type-checks and
 * mirrors every box about the middle of the page; 9.2.3 is what that cost.
 */
export function AnnotationLayer({
  path,
  page,
  annotations,
  stamp = "",
  onAskAboutAnnotation,
}: AnnotationLayerProps) {
  const { t } = useI18n();
  const toast = useOptionalToast();
  const [placed, setPlaced] = useState<PlacedAnnotation[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onPage = annotations.filter((a) => a.page === page && a.subtype !== "Widget");
    if (onPage.length === 0) {
      setPlaced([]);
      setOpenId(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const geometry = await getPageGeometry(path, page);
        if (cancelled) return;
        setPlaced(onPage.map((note) => ({ note, box: pdfRectToBox(note.rect, geometry) })));
      } catch {
        // The page still reads fine without other people's notes drawn on it.
        if (!cancelled) setPlaced([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, page, annotations]);

  if (placed.length === 0) return null;

  const active = openId ? placed.find((p) => p.note.id === openId)?.note ?? null : null;

  return (
    <div className="pdf-annotation-layer">
      {placed.map(({ note, box }) => {
        const isOpen = note.id === openId;
        const summary = note.contents || note.quoted;
        return (
          // raw-button: a hit area positioned over the page at the external annotation's PDF coordinates
          <button
            key={note.id}
            ref={isOpen ? anchorRef : undefined}
            type="button"
            className={`pdf-annotation pdf-annotation-${note.subtype.toLowerCase()}${
              note.contents ? " pdf-annotation-noted" : ""
            }${isOpen ? " pdf-annotation-selected" : ""}`}
            title={note.author ? t("annotations.byAuthor", { author: note.author, text: summary }) : summary}
            aria-label={t("annotations.fromDocument", { text: summary })}
            aria-haspopup="dialog"
            aria-expanded={isOpen}
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
            onClick={(e) => {
              e.stopPropagation();
              anchorRef.current = e.currentTarget;
              setOpenId((cur) => (cur === note.id ? null : note.id));
            }}
          />
        );
      })}
      {active && (
        <AnchoredMenu
          open={Boolean(active)}
          onClose={() => setOpenId(null)}
          anchorRef={anchorRef}
          className="anchored-popover cite-popover"
          align="start"
          role="dialog"
        >
          <div className="cite-popover-body">
            <p className="cite-popover-page">
              {active.author ? `${active.author} · ` : ""}
              {t("marks.onPage", { page })}
            </p>
            {active.contents && <p className="cite-diff-text">{active.contents}</p>}
            {active.quoted && <blockquote className="cite-popover-quote">“{active.quoted}”</blockquote>}
          </div>
          <div className="cite-popover-actions">
            {onAskAboutAnnotation && (
              <ListRow
                label={t("annotations.askAi")}
                onClick={() => {
                  const snippet = (active.contents || active.quoted).slice(0, 200);
                  setOpenId(null);
                  onAskAboutAnnotation(t("annotations.askPrompt", { page, text: snippet }));
                }}
              />
            )}
            <ListRow
              label={t("annotations.keepToRecord")}
              onClick={() => {
                const claim = active.contents || active.quoted;
                if (claim) {
                  addFinding(path, {
                    pages: [page],
                    claim,
                    evidence: active.quoted || "",
                    stamp,
                    author: "reader",
                  });
                  toast?.showToast(t("annotations.keptToast"), "success");
                }
                setOpenId(null);
              }}
            />
          </div>
        </AnchoredMenu>
      )}
    </div>
  );
}
