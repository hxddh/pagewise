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
export function OverrideChip({ overrides, box, column, onJump }: OverrideChipProps) {
  const { t } = useI18n();
  const first = overrides[0];
  if (!first) return null;
  const pages = overrides.map((o) => o.page);
  const title = overrides
    .map((o) => t("preview.overriddenByTitle", { target: o.target, page: o.page }))
    .join("\n");
  const text = t("preview.overriddenBy", { pages: pages.slice(0, 3).join(", ") + (pages.length > 3 ? "…" : "") });
  return (
    // raw-button: a line of margin text — the shared button's box would sit on the page edge.
    <button
      type="button"
      className={column ? "override-chip override-chip-column" : "override-chip"}
      style={{ top: box.top + box.height, left: box.left, width: column ? box.width : undefined }}
      title={title}
      aria-label={column ? undefined : text}
      onClick={() => onJump(first.page)}
    >
      {column ? text : "§"}
    </button>
  );
}
