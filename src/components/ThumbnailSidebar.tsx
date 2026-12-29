import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { labelForPage } from "../lib/page-labels";
import { renderThumbnail } from "../lib/pdf";
import type { LoadedDocument } from "../lib/types";
import { ListRow } from "./ui/ListRow";

/**
 * The pitch of one thumbnail row: the button plus the gap below it.
 *
 * Every windowing calculation in this file measures with it — how many rows fit,
 * which row is first, how tall the spacer above the window is, where to scroll
 * so the current page is revealed — so it has to be the distance from one row's
 * top to the next one's, not the height of the button alone.
 *
 * It was 112, the button height, while the list also applied an 8px gap. So the
 * true pitch was 120 and every one of those calculations was off by 8px per
 * row, drifting further the longer the document. Splitting the constant in two
 * makes the arithmetic mean what it says.
 *
 * The button height itself is what a portrait page needs: a 612x792 page drawn
 * at the sidebar's ~134px content width is ~173px tall, and the row also holds
 * the page number and its padding. At 112 the contents needed 144 and overflowed
 * — with `overflow: visible` the page number landed on top of the next
 * thumbnail, so every page but the last had its number covered.
 *
 * A wider page than portrait shrinks to fit rather than growing the row; see
 * `.thumb-canvas`. A fixed pitch and a content-determined height cannot both
 * win, and the pitch is what the virtualization depends on.
 */
const THUMB_GAP = 8;
/*
 * How wide a thumbnail is drawn: `renderThumbnail` sets the size inline, which
 * beats any stylesheet, so the column's width in `.thumb-sidebar` and this
 * number are one decision. 200 sidebar, less the list's and the button's
 * padding and the scrollbar any real document brings.
 */
const THUMB_IMAGE_WIDTH = 170;
/*
 * And the row that holds one, tall enough that a portrait page is not shrunk:
 * a Letter page at 170px across is 220px tall, and the label, the gap and the
 * button's own padding need about 36 more.
 */
const THUMB_BUTTON_HEIGHT = 256;
const THUMB_CHROME = 36;

/** Slides leave most of a portrait row empty (54.0): the row is as tall as the pages first measured need, one height for all. */
export function thumbButtonHeight(sizes: LoadedDocument["initialPageSizes"]): number {
  if (!sizes?.length) return THUMB_BUTTON_HEIGHT;
  const tallest = Math.max(...sizes.map(({ size }) => size.height / size.width));
  const needed = Math.round(THUMB_IMAGE_WIDTH * tallest) + THUMB_CHROME;
  // Not below a 16:9 slide's: a portrait page further on has to stay legible.
  return Math.min(THUMB_BUTTON_HEIGHT, Math.max(132, needed));
}
const OVERSCAN = 4;

interface ThumbnailSidebarProps {
  path: string;
  /** The file version on screen; a new one draws the thumbnails again. */
  stamp?: string;
  totalPages: number;
  currentPage: number;
  pageLabels?: string[];
  pageSizes?: LoadedDocument["initialPageSizes"];
  /** Replaces the header label so the sidebars can switch in place. */
  tabs?: React.ReactNode;
  /** The id the sidebar tabs name this panel by (`aria-controls`); with it, the sidebar is their tabpanel. */
  panelId?: string;
  onPageSelect: (page: number) => void;
}

const ThumbnailItem = memo(function ThumbnailItem({
  path,
  stamp,
  page,
  displayNum,
  active,
  onSelect,
  pageLabel,
  visible,
  height,
}: {
  path: string;
  stamp?: string;
  page: number;
  displayNum: string;
  active: boolean;
  onSelect: () => void;
  pageLabel: string;
  visible: boolean;
  height: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!active) return;
    const el = rootRef.current;
    const container = el?.closest(".thumb-list");
    if (!el || !container) return;
    const elRect = el.getBoundingClientRect();
    const boxRect = container.getBoundingClientRect();
    const outOfView = elRect.top < boxRect.top || elRect.bottom > boxRect.bottom;
    if (outOfView) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);

  useEffect(() => {
    if (!visible || !canvasRef.current) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    renderThumbnail(path, page, canvas, THUMB_IMAGE_WIDTH, () => cancelled).then(() => {
      if (!cancelled) canvas.dataset.drawn = "";
    }, () => {
      if (!cancelled && canvasRef.current) {
        const ctx = canvasRef.current.getContext("2d");
        if (ctx) {
          const fill =
            getComputedStyle(document.documentElement)
              .getPropertyValue("--bg-hover")
              .trim() || "#1a1a1e";
          ctx.fillStyle = fill;
          ctx.fillRect(0, 0, canvasRef.current.width, canvasRef.current.height);
        }
      }
    });
    return () => {
      cancelled = true;
    };
    // `stamp`: a recompiled file cancels what was queued for the old one.
  }, [visible, path, stamp, page]);

  return (
    <ListRow
      ref={rootRef}
      className="thumb-item"
      active={active}
      current="page"
      onClick={onSelect}
      title={pageLabel}
      aria-label={pageLabel}
      style={{ height }}
      leading={<canvas ref={canvasRef} className="thumb-canvas" />}
      trailing={<span className="thumb-label">{displayNum}</span>}
    />
  );
});

export const ThumbnailSidebar = memo(function ThumbnailSidebar({
  path,
  stamp,
  totalPages,
  currentPage,
  pageLabels,
  pageSizes,
  tabs,
  panelId,
  onPageSelect,
}: ThumbnailSidebarProps) {
  const { t } = useI18n();
  const buttonHeight = thumbButtonHeight(pageSizes);
  const rowHeight = buttonHeight + THUMB_GAP;
  const listRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 1, end: Math.min(totalPages, 12) });

  const updateRange = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const visibleCount = Math.ceil(el.clientHeight / rowHeight) + OVERSCAN * 2;
    // Clamp start to totalPages too — a stale (large) scrollTop carried over from
    // a longer document would otherwise yield start > end and render no rows.
    const rawStart = Math.floor(el.scrollTop / rowHeight) + 1 - OVERSCAN;
    const start = Math.min(
      Math.max(1, rawStart),
      Math.max(1, totalPages - visibleCount + 1),
    );
    const end = Math.min(totalPages, start + visibleCount);
    setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [totalPages, rowHeight]);

  useEffect(() => {
    updateRange();
  }, [totalPages, updateRange]);

  // On document switch the list's scrollTop and range survive (this is a single
  // persistent instance), so reset to the top and recompute for the new length.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = 0;
    setRange({ start: 1, end: Math.min(totalPages, 12) });
  }, [path, totalPages]);

  // The virtualized range is scroll-driven, so when the page changes externally
  // (nav, search jump, follow-agent) or the sidebar opens on a far page, the
  // active thumbnail can be outside the rendered window and never gets revealed.
  // Scroll it into view and recompute the range so it renders.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const rowTop = (currentPage - 1) * rowHeight;
    const rowBottom = rowTop + rowHeight;
    if (rowTop < el.scrollTop || rowBottom > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, rowTop - el.clientHeight / 2 + rowHeight / 2);
      updateRange();
    }
  }, [currentPage, rowHeight, updateRange]);

  const pages: number[] = [];
  for (let p = range.start; p <= range.end; p++) pages.push(p);

  return (
    <aside className="thumb-sidebar" aria-label={t("preview.pages")} id={panelId} role={panelId ? "tabpanel" : undefined}>
      <div className="thumb-sidebar-header">
        {tabs ?? <span>{t("preview.pages")}</span>}
      </div>
      <div
        className="thumb-list"
        ref={listRef}
        onScroll={updateRange}
        style={{ position: "relative" }}
      >
        <div style={{ height: (range.start - 1) * rowHeight }} aria-hidden />
        {pages.map((page) => {
          const printed = labelForPage(pageLabels ?? null, page);
          const displayNum = printed ? `${printed} · ${page}` : String(page);
          return (
            <ThumbnailItem
              key={page}
              path={path}
              stamp={stamp}
              page={page}
              displayNum={displayNum}
              active={page === currentPage}
              onSelect={() => onPageSelect(page)}
              pageLabel={t("preview.pageTitle", { page: printed ? `${printed} (${page})` : page })}
              visible
              height={buttonHeight}
            />
          );
        })}
        <div
          style={{ height: Math.max(0, (totalPages - range.end) * rowHeight) }}
          aria-hidden
        />
      </div>
    </aside>
  );
});
