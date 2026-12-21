import { Fragment } from "react";
import type { SectionOverride } from "../../document/knowledge-graph";
import { useI18n } from "../../i18n";
import type { PageMarginBox } from "./PageGutter";

interface OverrideChipProps {
  overrides: readonly SectionOverride[];
  box: PageMarginBox;
  /** The margin is the column: room for the words. Otherwise a § in the 24px margin, the words its label. */
  column: boolean;
  onJump: (page: number) => void;
}

/**
 * "Overridden on p. 31" at the foot of a section's margin (47.0).
 *
 * The knowledge graph has known since 42.1 which clauses say "notwithstanding
 * Section 4" and the assistant was told; a reader on Section 4 was not. It is
 * text in the secondary colour, not a fourth ink: the margin's three inks are
 * the reader's, the assistant's and the answers', and this is the document's
 * own structure. Beside the gutter, not in it — the gutter lays its entries
 * out against what they point at, and this points at the whole page.
 */
/** Pages listed; more are in the tooltip, and an ellipsis says there are. */
const MAX_LISTED = 3;
/** Where the page numbers go in the translated sentence: split on it, so no new key is needed. */
const SLOT = "\u0000";

export function OverrideChip({ overrides, box, column, onJump }: OverrideChipProps) {
  const { t } = useI18n();
  const first = overrides[0];
  if (!first) return null;
  const listed = overrides.slice(0, MAX_LISTED);
  const more = overrides.length > MAX_LISTED;
  const title = overrides
    .map((o) => t("preview.overriddenByTitle", { target: o.target, page: o.page }))
    .join("\n");
  const style = { top: box.top + box.height, left: box.left, width: column ? box.width : undefined };
  // One button a page (47.0.1): each listed page is its own stop for the keyboard
  // and a screen reader, named by what it says ("Section 4 is overridden on p. 12").
  const pageButton = (o: SectionOverride) => (
    // raw-button: a page number inside a line of margin text, not a control with a box.
    <button
      key={o.page}
      type="button"
      className="override-chip-page"
      aria-label={t("preview.overriddenByTitle", { target: o.target, page: o.page })}
      onClick={() => onJump(o.page)}
    >
      {o.page}
    </button>
  );
  if (column) {
    const [before = "", after = ""] = t("preview.overriddenBy", { pages: SLOT }).split(SLOT);
    return (
      <p className="override-chip override-chip-column" style={style} title={title}>
        {before}
        {listed.map((o, i) => (
          <Fragment key={o.page}>
            {i > 0 && ", "}
            {pageButton(o)}
          </Fragment>
        ))}
        {more && "…"}
        {after}
      </p>
    );
  }
  // The 24px margin: a § named with the whole list goes to the first page; the
  // others follow it as their own stops, shown under it on hover or focus.
  const text = t("preview.overriddenBy", { pages: listed.map((o) => o.page).join(", ") + (more ? "…" : "") });
  return (
    <div className="override-chip" style={style} title={title}>
      {/* raw-button: a line of margin text — the shared button's box would sit on the page edge. */}
      <button type="button" className="override-chip-page" aria-label={text} onClick={() => onJump(first.page)}>
        §
      </button>
      {listed.length > 1 && <span className="override-chip-more">{listed.slice(1).map(pageButton)}</span>}
    </div>
  );
}
