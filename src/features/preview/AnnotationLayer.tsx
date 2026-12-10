import { useEffect, useRef, useState } from "react";
import { MessageSquareText } from "lucide-react";
import { useI18n } from "../../i18n";
import { useOptionalToast } from "../../hooks/useToast";
import { addFinding, findingForAnnotation, setFindingStruck } from "../../lib/finding-store";
import { getPageGeometry } from "../../lib/pdf";
import type { DocAnnotation } from "../../lib/pdf-annotations";
import { fenceData, inlineData, quotedData } from "../../lib/prompt-fence";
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

/** A short, stable hash — enough to tell two notes' words apart in a dedupe key. */
function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * The key a kept annotation is deduplicated by: page, rectangle and words
 * (v42.1). pdf.js's id is not used — it is per parse, and a re-saved file can
 * renumber it while the note on the page is the same note.
 */
export function annotationRef(note: Pick<DocAnnotation, "page" | "rect" | "contents" | "quoted">): string {
  const r = note.rect;
  const rect = [r.x, r.y, r.width, r.height].map((n) => Math.round(n)).join(",");
  return `pdf:${note.page}:${rect}:${hashText(`${note.contents}\u0000${note.quoted}`)}`;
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
 * The outline takes no pointer events (v42.1). 42.0 made every annotation a
 * button the size of its rectangle, and a highlighted sentence — the one
 * somebody already said matters — could no longer be selected, marked, asked
 * about in the margin or double-clicked to zoom. The note opens from a small
 * tab at the outline's corner instead: a real button, reachable by Tab.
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
  const { t, locale } = useI18n();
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

  const keepToRecord = (note: DocAnnotation) => {
    const ref = annotationRef(note);
    if (findingForAnnotation(path, ref)) {
      toast?.showToast(t("annotations.alreadyKept"), "default");
      return;
    }
    const struck = findingForAnnotation(path, ref, true);
    if (struck) {
      setFindingStruck(path, struck.id, false);
      toast?.showToast(t("annotations.keptToast"), "success");
      return;
    }
    const contents = inlineData(note.contents, 400);
    const quoted = inlineData(note.quoted, 400);
    if (!contents && !quoted) return;
    // The claim says whose words these are: a note in the PDF, not something
    // the reader or the assistant established. The evidence is the text the
    // annotation covers, so the record can find it on the page; a note with
    // none cites its page only.
    const claim = contents
      ? t("annotations.noteClaim", { text: contents })
      : t("annotations.highlightClaim", { text: quoted });
    const created = addFinding(path, {
      pages: [page],
      claim,
      evidence: quoted,
      stamp,
      origin: "pdf-annotation",
      ...(note.author ? { originAuthor: note.author } : {}),
      annotationRef: ref,
    });
    if (created) toast?.showToast(t("annotations.keptToast"), "success");
  };

  return (
    <div className="pdf-annotation-layer">
      {placed.map(({ note, box }) => {
        const isOpen = note.id === openId;
        const summary = note.contents || note.quoted;
        const label = note.author
          ? t("annotations.byAuthor", { author: note.author, text: summary })
          : summary;
        return (
          <div
            key={note.id}
            className={`pdf-annotation pdf-annotation-${note.subtype.toLowerCase()}${
              note.contents ? " pdf-annotation-noted" : ""
            }${isOpen ? " pdf-annotation-selected" : ""}`}
            style={{
              left: `${box.left * 100}%`,
              top: `${box.top * 100}%`,
              width: `${box.width * 100}%`,
              height: `${box.height * 100}%`,
            }}
          >
            {/* raw-button: a corner tab on the external annotation's outline, the only part that takes the pointer */}
            <button
              ref={isOpen ? anchorRef : undefined}
              type="button"
              className="pdf-annotation-handle"
              title={label}
              aria-label={t("annotations.fromDocument", { text: summary })}
              aria-haspopup="dialog"
              aria-expanded={isOpen}
              onClick={(e) => {
                e.stopPropagation();
                anchorRef.current = e.currentTarget;
                setOpenId((cur) => (cur === note.id ? null : note.id));
              }}
            >
              <MessageSquareText size={10} aria-hidden />
            </button>
          </div>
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
                  setOpenId(null);
                  // The note is somebody else's words: fenced as data, never
                  // read as the reader's instruction (v42.1).
                  const data = [
                    ...(active.author ? [`author: ${quotedData(active.author, 80)}`] : []),
                    ...(active.contents ? [`note: ${quotedData(active.contents, 300)}`] : []),
                    ...(active.quoted ? [`highlighted text: ${quotedData(active.quoted, 300)}`] : []),
                  ];
                  onAskAboutAnnotation(
                    `${t("annotations.askPrompt", { page })}\n\n${fenceData(data, locale)}`,
                  );
                }}
              />
            )}
            <ListRow
              label={t("annotations.keepToRecord")}
              onClick={() => {
                keepToRecord(active);
                setOpenId(null);
              }}
            />
          </div>
        </AnchoredMenu>
      )}
    </div>
  );
}
