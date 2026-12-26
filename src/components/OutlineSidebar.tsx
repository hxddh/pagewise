import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useI18n } from "../i18n";
import { activeHeadingIndex, outlineTree, visibleOutlineRows } from "../lib/outline-nav";
import { labelForPage } from "../lib/page-labels";
import type { DocHeading } from "../lib/types";
import { ListRow } from "./ui/ListRow";

const MAX_OUTLINE_DEPTH = 5;
const VIRTUALIZE_THRESHOLD = 80;
const OUTLINE_ROW_PITCH = 30;
const OUTLINE_OVERSCAN = 12;

interface OutlineSidebarProps {
  outline: DocHeading[];
  currentPage: number;
  pageLabels?: string[];
  /** A section map's line for the section starting on a page (38.0). */
  summaries?: ReadonlyMap<number, string>;
  /** Rendered in the header so the two sidebars switch in place. */
  tabs: React.ReactNode;
  /** The id the sidebar tabs name this panel by (`aria-controls`); with it, the sidebar is their tabpanel. */
  panelId?: string;
  /** Under the tree, outside it: the tables and definitions groups (47.0). */
  footer?: React.ReactNode;
  onSelect: (heading: DocHeading) => void;
}

/**
 * Chapter navigation.
 *
 * Most PDFs carry no bookmarks — a 117-page textbook in the test fixtures
 * carries none — so for those this list is the only structure the document has.
 * It is recovered from the page text when the document is opened; nothing here
 * re-reads the file.
 *
 * Collapsible per entry since 39.0: a 300-page book's outline was a flat wall.
 * Each entry with sub-entries folds; by default the path to the section the
 * reader is in is open and the rest is folded, and it follows them as they
 * read. An entry the reader opened or closed stays as they left it. The keys
 * are the tree pattern's: → opens, ← closes (or goes to the parent).
 */
export const OutlineSidebar = memo(function OutlineSidebar({
  outline,
  currentPage,
  pageLabels,
  summaries,
  tabs,
  panelId,
  footer,
  onSelect,
}: OutlineSidebarProps) {
  const { t } = useI18n();
  const listRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  // Several sections can start on a page; the one the reader chose is where they are, while they stay on it.
  const [chosen, setChosen] = useState<DocHeading | null>(null);
  const chosenAt = chosen?.page === currentPage ? outline.findIndex((h) => h.page === chosen.page && h.title === chosen.title) : -1;
  const active = chosenAt >= 0 ? chosenAt : activeHeadingIndex(outline, currentPage);
  const tree = useMemo(() => outlineTree(outline), [outline]);
  // What the reader opened or closed by hand; everything else follows `active`.
  const [overrides, setOverrides] = useState<ReadonlyMap<number, boolean>>(new Map());
  // Reset only when the headings themselves change: the parent builds a fresh array
  // on every render, and a page turn wiped what the reader had opened or closed.
  const outlineKey = useMemo(() => outline.map((h) => `${h.level}\u0001${h.page}\u0001${h.title}`).join("\u0002"), [outline]);
  useEffect(() => setOverrides(new Map()), [outlineKey]);
  const rows = useMemo(() => {
    const here = outline.flatMap((h, i) => (h.page === outline[active]?.page ? [i] : []));
    return visibleOutlineRows(tree, here, overrides);
  }, [outline, tree, active, overrides]);
  const isOpen = useCallback(
    (i: number) => rows.open.has(i),
    [rows],
  );
  const setOpen = useCallback((i: number, open: boolean) => {
    setOverrides((prev) => new Map(prev).set(i, open));
  }, []);
  const visible = rows.indices;
  /**
   * Each entry's place among its siblings, for `aria-posinset`/`aria-setsize`:
   * a virtualised list renders only a window of rows, and a screen reader
   * counts only what it is given (v47 review).
   */
  const siblings = useMemo(() => {
    const byParent = new Map<number, number[]>();
    tree.parent.forEach((p, i) => {
      const list = byParent.get(p);
      if (list) list.push(i);
      else byParent.set(p, [i]);
    });
    const pos: number[] = [];
    const size: number[] = [];
    for (const list of byParent.values()) {
      list.forEach((i, at) => {
        pos[i] = at + 1;
        size[i] = list.length;
      });
    }
    return { pos, size };
  }, [tree]);
  // One Tab stop for the whole tree (roving tabindex): the entry last focused,
  // else the reader's section, else the first; the arrows move within.
  const [focusedEntry, setFocusedEntry] = useState<number | null>(null);
  const virtualized = visible.length > VIRTUALIZE_THRESHOLD;
  const [windowRange, setWindowRange] = useState({
    start: 0,
    end: Math.min(visible.length, 40),
  });

  const rowCount = visible.length;
  const activeRow = visible.indexOf(active);
  const updateWindow = useCallback(() => {
    if (!virtualized) return;
    const el = listRef.current;
    if (!el) return;
    const height = el.clientHeight || 600;
    const visible = Math.ceil(height / OUTLINE_ROW_PITCH) + OUTLINE_OVERSCAN * 2;
    const rawStart = Math.floor(el.scrollTop / OUTLINE_ROW_PITCH) - OUTLINE_OVERSCAN;
    const start = Math.min(
      Math.max(0, rawStart),
      Math.max(0, rowCount - visible),
    );
    const end = Math.min(rowCount, start + visible);
    setWindowRange((prev) =>
      prev.start === start && prev.end === end ? prev : { start, end },
    );
  }, [virtualized, rowCount]);

  useEffect(() => {
    if (!virtualized) return;
    updateWindow();
  }, [virtualized, rowCount, updateWindow]);

  // Follow the reader: paging through the document should move the highlight
  // into view rather than leave it scrolled off.
  useEffect(() => {
    if (virtualized && activeRow >= 0 && listRef.current) {
      const list = listRef.current;
      const rowTop = activeRow * OUTLINE_ROW_PITCH;
      const rowBottom = rowTop + OUTLINE_ROW_PITCH;
      if (rowTop < list.scrollTop || rowBottom > list.scrollTop + list.clientHeight) {
        list.scrollTop = Math.max(0, rowTop - list.clientHeight / 2);
        updateWindow();
      }
      return;
    }
    const el = activeRef.current;
    const list = el?.closest(".outline-list");
    if (!el || !list) return;
    const elRect = el.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (elRect.top < listRect.top || elRect.bottom > listRect.bottom) {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeRow, virtualized, updateWindow]);

  const pendingFocusRef = useRef<number | null>(null);
  const focusVisibleRow = useCallback(
    (rowIdx: number) => {
      if (rowIdx < 0 || rowIdx >= visible.length) return;
      const targetIndex = visible[rowIdx]!;
      const nav = listRef.current;
      if (!nav) return;
      const existing = nav.querySelector<HTMLButtonElement>(`button.outline-item[data-index="${targetIndex}"]`);
      if (existing) {
        existing.focus();
        return;
      }
      if (virtualized) {
        pendingFocusRef.current = targetIndex;
        const rowTop = rowIdx * OUTLINE_ROW_PITCH;
        const rowBottom = rowTop + OUTLINE_ROW_PITCH;
        if (rowTop < nav.scrollTop) nav.scrollTop = rowTop;
        else if (rowBottom > nav.scrollTop + nav.clientHeight) {
          nav.scrollTop = Math.max(0, rowBottom - nav.clientHeight);
        }
        updateWindow();
      }
    },
    [visible, virtualized, updateWindow],
  );

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (target === null) return;
    const btn = listRef.current?.querySelector<HTMLButtonElement>(`button.outline-item[data-index="${target}"]`);
    if (btn) {
      pendingFocusRef.current = null;
      btn.focus();
    }
  }, [windowRange, visible]);

  const start = virtualized ? windowRange.start : 0;
  const end = virtualized ? windowRange.end : rowCount;
  const rendered = visible.slice(start, end);
  const preferredStop =
    focusedEntry !== null && visible.includes(focusedEntry) ? focusedEntry : visible.includes(active) ? active : visible[0];
  // A stop scrolled out of a virtualised window is not in the DOM: the first row drawn stands in.
  const tabStop = preferredStop !== undefined && rendered.includes(preferredStop) ? preferredStop : rendered[0];
  const topPad = virtualized ? start * OUTLINE_ROW_PITCH : 0;
  const bottomPad = virtualized ? Math.max(0, (rowCount - end) * OUTLINE_ROW_PITCH) : 0;

  return (
    <aside
      className={`thumb-sidebar outline-sidebar${outline.length === 0 ? " outline-sidebar-catalog-only" : ""}`}
      aria-label={t("preview.outline")}
      id={panelId}
      role={panelId ? "tabpanel" : undefined}
    >
      <div className="thumb-sidebar-header">
        {tabs}
      </div>
      {outline.length > 0 && (
        <nav
          ref={listRef}
          className={virtualized ? "outline-list outline-list-long" : "outline-list"}
          role="tree"
          aria-label={t("preview.outline")}
          onScroll={virtualized ? updateWindow : undefined}
          onFocus={(e) => {
            const row = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("button.outline-item") : null;
            const i = row ? Number(row.dataset.index) : NaN;
            if (Number.isInteger(i)) setFocusedEntry(i);
          }}
          onKeyDown={(e) => {
            const target = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("button.outline-item") : null;
            const i = target ? Number(target.dataset.index) : NaN;
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              if (!Number.isInteger(i)) return;
              e.preventDefault();
              if (e.key === "ArrowRight" && tree.hasChildren[i] && !isOpen(i)) setOpen(i, true);
              else if (e.key === "ArrowLeft" && tree.hasChildren[i] && isOpen(i)) setOpen(i, false);
              else if (e.key === "ArrowLeft" && tree.parent[i]! >= 0) {
                const parentRow = visible.indexOf(tree.parent[i]!);
                focusVisibleRow(parentRow);
              }
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            if (visible.length === 0) return;
            e.preventDefault();
            const curRow = Number.isInteger(i) ? visible.indexOf(i) : -1;
            const delta = e.key === "ArrowDown" ? 1 : -1;
            const nextRow = curRow < 0 ? 0 : (curRow + delta + visible.length) % visible.length;
            focusVisibleRow(nextRow);
          }}
        >
          {topPad > 0 && <div style={{ height: topPad, flexShrink: 0 }} aria-hidden />}
          {rendered.map((i) => {
            const heading = outline[i]!;
            const hasChildren = tree.hasChildren[i];
            const open = hasChildren && isOpen(i);
            const printed = labelForPage(pageLabels ?? null, heading.page);
            const pageDisplay = printed ?? String(heading.page);
            // Under the first entry on the section's page; a virtualized list keeps its row pitch, so there it is the tooltip.
            const summary = summaries?.get(heading.page) && outline[i - 1]?.page !== heading.page ? summaries.get(heading.page) : undefined;
            return (
              <ListRow
                key={`${heading.page}-${i}-${heading.title}`}
                ref={i === active ? activeRef : undefined}
                className={`outline-item level-${heading.level}`}
                role="treeitem"
                aria-level={Math.max(1, heading.level)}
                aria-posinset={siblings.pos[i]}
                aria-setsize={siblings.size[i]}
                tabIndex={i === tabStop ? 0 : -1}
                data-index={i}
                aria-expanded={hasChildren ? open : undefined}
                active={i === active}
                style={
                  {
                    "--outline-depth": Math.min(Math.max(heading.level, 1), MAX_OUTLINE_DEPTH) - 1,
                  } as CSSProperties
                }
                title={`${heading.title} · ${t("preview.pageHit", { page: printed ? `${printed} (${heading.page})` : heading.page })}${summary ? `\n${summary}` : ""}`}
                onClick={() => {
                  setChosen(heading);
                  onSelect(heading);
                }}
                leading={
                  hasChildren ? (
                    <span
                      className="outline-fold"
                      aria-hidden
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(i, !open);
                      }}
                    >
                      {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    </span>
                  ) : (
                    <span className="outline-fold" aria-hidden />
                  )
                }
                label={<span className="outline-title">{heading.title}</span>}
                meta={summary && !virtualized ? <span className="outline-summary">{summary}</span> : undefined}
                trailing={<span className="outline-page">{pageDisplay}</span>}
              />
            );
          })}
          {bottomPad > 0 && <div style={{ height: bottomPad, flexShrink: 0 }} aria-hidden />}
        </nav>
      )}
      {footer}
    </aside>
  );
});
