import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  Undo2,
} from "lucide-react";
import { useI18n } from "../i18n";
import { AnchoredMenu } from "./AnchoredMenu";
import { FileName } from "./FileName";
import { Button } from "./ui/Button";
import { IconChevronLeft, IconChevronRight } from "./Icon";
import { Input } from "./ui/Field";
import { ListRow } from "./ui/ListRow";
import { requestOpenDocSearch } from "../lib/events";
import { Tabs } from "./ui/Tabs";
import { focusReader } from "../lib/preview-actions";
import { labelForPage, pageForLabel } from "../lib/page-labels";
import { steppedPage } from "../features/preview/page-layout";
import { formatZoomLabel, isSameZoom, ZOOM_PRESETS, type ZoomMode } from "../lib/zoom";
import { PAGE_TONES, type PageTone } from "../lib/preferences";
import { useThemeIfProvided } from "../hooks/useTheme";
import { useOptionalToast } from "../hooks/useToast";
import { ASSISTANT_PANEL_ID } from "../lib/panel-ids";
import { invoke } from "@tauri-apps/api/core";
import { isApple, modKey } from "../lib/shortcut-display";
import { popupMenu } from "../lib/native-popup-menu";
import { PopupMenuFallback, type FallbackMenu } from "./PopupMenuFallback";
import { subscribeWriteHealth, unsavedWrites } from "../lib/store-health";
import type { RecentFile } from "../lib/recent-files";
import { dragRegion } from "../lib/titlebar";

/**
 * The workspace's one header strip.
 *
 * Until 19.0 there were two strips at the same height: the document toolbar
 * (filename, page controls, thumbnails, region mode, zoom) and the assistant
 * panel's header (tabs, collapse, overflow) — nine controls between them.
 * They are one strip now: file name, page position, the panel's tabs, and one
 * overflow menu; everything else moved into the overflow or stayed a shortcut
 * (⌘F, ⌘+, ⌘-, ⌘\, ⌘[, ⌘]).
 *
 * 39.0 made the strip honest about the reading state rather than adding to it:
 * the zoom percentage sits in the page pill and opens the presets (they were
 * seven rows of ⋯), the section is named, the sidebar has a button
 * where it had only ⌘B and a ⋯ row, and the assistant button stays put as a
 * toggle. ⋯ keeps only what has no other home; the palette (⌘K) lists all of it.
 *
 * It is rendered by the preview pane's toolbar component, which still receives
 * the zoom/thumbnail/region state from the viewer; where it draws — a slot
 * above both columns — arrives through the context below.
 */
export interface WorkspaceChrome {
  /** Where the strip renders: the workspace's own header slot. */
  slot: HTMLElement | null;
  /** Which half of the assistant column is showing, and its badge count. */
  panelTab: "chat" | "record";
  setPanelTab: (tab: "chat" | "record") => void;
  recordCount: number;
  agentOpen: boolean;
  /** The conversation has something in it, and a run is not going: the two
   *  conditions Clear chat stands down under. */
  hasMessages: boolean;
  busy: boolean;
  onOpenExport: () => void;
  onClearChat: () => void;
  onToggleAgent: () => void;
  /** The other documents, in the file name's menu (56.0): the last ones, another file, and the library. */
  recents?: readonly RecentFile[];
  onOpenRecent?: (path: string) => void;
  onOpenFile?: () => void;
  onOpenLibrary?: () => void;
  onOpenSettings?: () => void;
  /** The command palette (⌘K): every command, the overflow's included. */
  onOpenPalette?: () => void;
}

const WorkspaceChromeContext = createContext<WorkspaceChrome | null>(null);

export function WorkspaceChromeProvider({
  value,
  children,
}: {
  value: WorkspaceChrome;
  children: ReactNode;
}) {
  return <WorkspaceChromeContext.Provider value={value}>{children}</WorkspaceChromeContext.Provider>;
}

export function useWorkspaceChrome(): WorkspaceChrome | null {
  return useContext(WorkspaceChromeContext);
}

export interface WorkspaceHeaderProps {
  filename: string;
  /** The document's path, for the file name's right-click menu (47.0). */
  path?: string;
  page: number;
  totalPages: number;
  /** What the pages call themselves, when that differs from where they sit. */
  pageLabels?: string[];
  zoom: ZoomMode;
  /** The scale a fit mode resolved to, for the readout (39.0). */
  zoomScale?: number;
  onZoomChange: (zoom: ZoomMode) => void;
  onPageChange: (page: number) => void;
  /** Single-page step (< / >), so stepping one sheet does not push jump history. */
  onStepPage?: (page: number) => void;
  /** The section the reader is in, when the document has an outline (39.0). */
  section?: string | null;
  canGoBack?: boolean;
  backPage?: number;
  onGoBack?: () => void;
  canGoForward?: boolean;
  forwardPage?: number;
  onGoForward?: () => void;
  thumbsVisible: boolean;
  onToggleThumbs: () => void;
  /** Region-marking mode. Absent on documents that cannot be marked. */
  regionMode?: boolean;
  onToggleRegionMode?: () => void;
}

const PAGE_TONE_LABEL = {
  white: "settings.pageToneWhite",
  warm: "settings.pageToneWarm",
  dim: "settings.pageToneDim",
} as const satisfies Record<PageTone, string>;

/**
 * The zoom readout (39.0): the percentage the page is drawn at, in the page
 * pill, opening the presets. `formatZoomLabel` existed for this and nothing
 * called it, so no reader could tell what zoom they were at.
 *
 * The page's tone is chosen here too since 47.0, under the sizes: both are how
 * the page is drawn, and the tone is tried while looking at the page, not from
 * a Settings row the page is hidden behind.
 */
function ZoomReadout({
  pages,
  zoom,
  zoomScale,
  onZoomChange,
}: {
  pages: number;
  zoom: ZoomMode;
  zoomScale?: number;
  onZoomChange: (zoom: ZoomMode) => void;
}) {
  const { t } = useI18n();
  const theme = useThemeIfProvided();
  const toast = useOptionalToast();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const mod = modKey();
  const label = formatZoomLabel(zoom, zoomScale);
  return (
    <>
      <Button
        ref={ref}
        variant="ghost"
        size="md"
        className="toolbar-btn toolbar-zoom"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={t("preview.zoomLabel", { zoom: label })}
        aria-label={t("preview.zoomLabel", { zoom: label })}
      >
        {label}
      </Button>
      <AnchoredMenu open={open} onClose={() => setOpen(false)} anchorRef={ref} align="start" className="anchored-popover">
        {ZOOM_PRESETS.filter((z) => z.value !== "two-page" || pages > 1).map((z) => (
          <ListRow
            key={z.labelKey}
            role="menuitemradio"
            aria-checked={isSameZoom(zoom, z.value)}
            className="zoom-menu-item"
            leading={<Tick on={isSameZoom(zoom, z.value)} />}
            label={t(z.labelKey)}
            trailing={
              z.value === "fit-width" ? <kbd>{mod + "0"}</kbd> : z.value === "fit-page" ? <kbd>{mod + "9"}</kbd> : undefined
            }
            onClick={() => {
              setOpen(false);
              onZoomChange(z.value);
            }}
          />
        ))}
        {theme && <div className="zoom-menu-divider" role="separator" />}
        {theme &&
          PAGE_TONES.map((tone) => (
            <ListRow
              key={tone}
              role="menuitemradio"
              aria-checked={theme.pageTone === tone}
              className="zoom-menu-item"
              leading={<Tick on={theme.pageTone === tone} />}
              label={t("preview.pageToneOption", { tone: t(PAGE_TONE_LABEL[tone]) })}
              onClick={() => {
                setOpen(false);
                theme.setPageTone(tone).catch(() => toast?.showToast(t("settings.saveFailed"), "error"));
              }}
            />
          ))}
      </AnchoredMenu>
    </>
  );
}

/** The choice in force, before its row as a native menu has it (57.0): a grey band read as the pointer's. */
const Tick = ({ on }: { on: boolean }) => <span className="menu-tick">{on && <Check size={12} aria-hidden />}</span>;

/** Recent documents in the file name's menu. */
const RECENTS_SHOWN = 3;

/**
 * The file name is the way to the other documents (v34). It opened the library, a drawer as tall as the window
 * for a file or two; since 56.0 it is a menu, with the library as its last row.
 */
function FileNameMenu({
  basename,
  filename,
  path,
  chrome,
  onContextMenu,
}: {
  basename: string;
  filename: string;
  path?: string;
  chrome: WorkspaceChrome;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const others = (chrome.recents ?? []).filter((f) => f.path !== path).slice(0, RECENTS_SHOWN);
  const row = (key: string, label: ReactNode, run: () => void, title?: string, trailing?: ReactNode) => (
    <ListRow
      key={key}
      role="menuitem"
      className="zoom-menu-item"
      label={<span className="file-menu-name">{label}</span>}
      title={title}
      trailing={trailing}
      onClick={() => {
        setOpen(false);
        run();
      }}
    />
  );
  return (
    <>
      <Button
        ref={ref}
        variant="ghost"
        size="md"
        className="preview-filename preview-filename-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${basename} — ${t("sidebar.library")}`}
        title={filename}
        onContextMenu={onContextMenu}
      >
        <span className="preview-filename-text">
          <FileName name={basename} />
        </span>
        <ChevronDown size={12} aria-hidden />
      </Button>
      <AnchoredMenu open={open} onClose={() => setOpen(false)} anchorRef={ref} align="start" className="anchored-popover file-menu">
        {others.map((f) => row(f.path, <FileName name={f.name} />, () => chrome.onOpenRecent?.(f.path), f.path))}
        {others.length > 0 && <div className="zoom-menu-divider" role="separator" />}
        {chrome.onOpenFile && row("open", t("sidebar.openDocument"), chrome.onOpenFile, undefined, <kbd>{modKey()}O</kbd>)}
        {chrome.onOpenLibrary && row("library", t("sidebar.library"), chrome.onOpenLibrary)}
      </AnchoredMenu>
    </>
  );
}

function PageNav({
  page,
  totalPages,
  pageLabels,
  onPageChange,
  onStepPage,
  paired,
  zoom,
}: {
  page: number;
  totalPages: number;
  pageLabels?: string[];
  onPageChange: (page: number) => void;
  onStepPage?: (page: number) => void;
  /** Pages stand side by side: a step is a pair (48.0). */
  paired: boolean;
  /** The zoom readout, the pill's last segment. */
  zoom: ReactNode;
}) {
  const { t } = useI18n();
  // What is printed on this page, when it is not simply the page's position.
  const printed = labelForPage(pageLabels ?? null, page);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(page));
  const inputRef = useRef<HTMLInputElement>(null);
  // Room for the longest number this document has (56.0): the arrows stay under the pointer from page 9 to 10.
  const longest = useMemo(() => Math.min(6, Math.max(0, ...(pageLabels ?? []).map((l) => l.length))), [pageLabels]);

  useEffect(() => {
    setDraft(String(page));
  }, [page]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  // A one-page document has nowhere to go, but the strip keeps its centre
  // (21.0) — and since 39.0 the pill still carries the zoom readout.
  if (totalPages <= 1) return <div className="toolbar-group toolbar-group-page">{zoom}</div>;

  function commit() {
    // A printed number first, when the document prints any: a reader looking
    // at a footer that says 47 means that page, not the 47th sheet. Falls
    // through when the number is not printed, or is printed twice.
    const byLabel = pageForLabel(pageLabels ?? null, draft);
    if (byLabel !== null) {
      onPageChange(byLabel);
      setDraft(String(byLabel));
      setEditing(false);
      return;
    }
    const n = parseInt(draft, 10);
    if (!Number.isFinite(n)) {
      setDraft(String(page));
      setEditing(false);
      return;
    }
    const clamped = Math.min(totalPages, Math.max(1, n));
    onPageChange(clamped);
    setDraft(String(clamped));
    setEditing(false);
  }

  const mod = modKey();
  const step = (direction: 1 | -1) => (onStepPage ?? onPageChange)(steppedPage(page, direction, paired));
  const ofPages = t("preview.pageOf", { page, total: totalPages });
  const position = (
    <>
      {/* The printed number leads; the position follows, quieter. Shown
          only where the two disagree. */}
      {longest > 0 && (
        <span className="toolbar-page-printed" style={{ minWidth: `${longest}ch` }}>
          {printed}
        </span>
      )}
      <span className="toolbar-page-current" style={{ minWidth: `${String(totalPages).length}ch` }}>
        {page}
      </span>
      <span className="toolbar-page-sep">/</span>
      <span className="toolbar-page-total">{totalPages}</span>
    </>
  );
  return (
    <div className="toolbar-group toolbar-group-page">
      <Button
        variant="ghost"
        size="md"
        className="toolbar-btn"
        disabled={steppedPage(page, -1, paired) < 1}
        onClick={() => step(-1)}
        title={t("preview.previousPageHint", { mod })}
        aria-label={t("preview.previousPage")}
      >
        <IconChevronLeft size={14} />
      </Button>
      {editing ? (
        // Typed over the number it stands for, at its size: nothing beside it moves.
        <span className="ui-btn ui-btn--md toolbar-btn toolbar-page-label toolbar-page-editing">
          {position}
          <Input
            ref={inputRef}
            size="sm"
            numeric
            className="toolbar-page-input"
            value={draft}
            // Digits only where pages are numbered with digits; a document that
            // prints "iv" or "A-1" needs those characters to reach `commit`.
            onChange={(e) =>
              setDraft(
                pageLabels ? e.target.value.slice(0, 24) : e.target.value.replace(/\D/g, ""),
              )
            }
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              }
              if (e.key === "Escape") {
                setDraft(String(page));
                setEditing(false);
              }
              // Once the field is gone, or its blur commits what Escape gave up: the page has the keys (56.0).
              if (e.key === "Enter" || e.key === "Escape") requestAnimationFrame(focusReader);
            }}
            aria-label={ofPages}
          />
        </span>
      ) : (
        <Button
          variant="ghost"
          size="md"
          className="toolbar-btn toolbar-page-label"
          onClick={() => setEditing(true)}
          title={ofPages}
          aria-label={ofPages}
        >
          {position}
        </Button>
      )}
      <Button
        variant="ghost"
        size="md"
        className="toolbar-btn"
        disabled={steppedPage(page, 1, paired) > totalPages}
        onClick={() => step(1)}
        title={t("preview.nextPageHint", { mod })}
        aria-label={t("preview.nextPage")}
      >
        <IconChevronRight size={14} />
      </Button>
      {zoom}
    </div>
  );
}

/**
 * "Not saved", beside the file name, while a write of the conversation, the
 * marks or the record keeps failing (24.0). The toast says it once and goes;
 * this stays until a write of that kind lands, so a reader who missed the toast
 * still sees that what is on screen is not on disk. Status, not a control.
 */
function NotSaved() {
  const { t } = useI18n();
  const unsaved = useSyncExternalStore(subscribeWriteHealth, unsavedWrites);
  if (unsaved.length === 0) return null;
  return (
    <span
      className="preview-not-saved"
      role="status"
      title={unsaved.map((kind) => t(`toast.writeFailed.${kind}`)).join("\n")}
    >
      {t("preview.notSaved")}
    </span>
  );
}

export function WorkspaceHeader({
  filename,
  path,
  page,
  totalPages,
  pageLabels,
  zoom,
  zoomScale,
  onZoomChange,
  onPageChange,
  onStepPage,
  section,
  canGoBack = false,
  backPage = 0,
  onGoBack,
  canGoForward = false,
  forwardPage = 0,
  onGoForward,
  thumbsVisible,
  onToggleThumbs,
  regionMode,
  onToggleRegionMode,
}: WorkspaceHeaderProps) {
  const { t } = useI18n();
  const chrome = useWorkspaceChrome();
  const [menuOpen, setMenuOpen] = useState(false);
  const [fileMenu, setFileMenu] = useState<FallbackMenu | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const mod = modKey();

  const basename = filename.includes("/")
    ? filename.slice(filename.lastIndexOf("/") + 1)
    : filename;
  const close = () => setMenuOpen(false);
  /** A menu row's handler: dismiss the menu, then do the thing. */
  const run = (action: () => void) => () => {
    close();
    action();
  };

  // The file name's right-click menu (47.0), as a document window's title has one:
  // where the file is, and its path. The reveal goes through Rust's allowlist.
  const openFileMenu = (e: React.MouseEvent) => {
    if (!path) return;
    e.preventDefault();
    const at = { x: e.clientX, y: e.clientY };
    const items = [
      {
        id: "reveal",
        label: t(isApple() ? "preview.showInFinder" : "preview.showInFolder"),
        run: () => void invoke("reveal_document_cmd", { path }).catch(() => {}),
      },
      { id: "copy-path", label: t("preview.copyPath"), run: () => void navigator.clipboard?.writeText(path).catch(() => {}) },
    ];
    // The system's menu, else the webview's (47.1.0): the right-click is already taken.
    void popupMenu(items, at).then((shown) => {
      if (!shown) setFileMenu({ items, at });
    });
  };

  const drag = dragRegion();
  return (
    <header className="preview-toolbar preview-toolbar-slim" {...drag}>
      <div className="toolbar-left" {...drag}>
        {/* The page sidebar (thumbnails / outline) had no way in on screen, only ⌘B and a ⋯ row (39.0). */}
        {totalPages > 1 && (
          <Button
            variant="ghost"
            size="md"
            icon
            className="toolbar-btn header-sidebar-toggle"
            aria-pressed={thumbsVisible}
            onClick={onToggleThumbs}
            aria-label={thumbsVisible ? t("preview.thumbnailsHide") : t("preview.thumbnailsShow")}
            title={`${thumbsVisible ? t("preview.thumbnailsHide") : t("preview.thumbnailsShow")} (${mod}B)`}
          >
            {thumbsVisible ? <PanelLeftClose size={16} aria-hidden /> : <PanelLeftOpen size={16} aria-hidden />}
          </Button>
        )}
        <div className="toolbar-names" {...drag}>
          {chrome?.onOpenLibrary ? (
            <FileNameMenu basename={basename} filename={filename} path={path} chrome={chrome} onContextMenu={openFileMenu} />
          ) : (
            <span className="preview-filename" title={filename} onContextMenu={openFileMenu}>
              <FileName name={basename} />
            </span>
          )}
          {/* Where in a long document, not only which sheet (39.0). Beside the document's name since 56.0: in the
              page pill its length moved the arrows at every turn. */}
          {section ? (
            <span className="toolbar-page-section" title={section} {...drag}>
              {section}
            </span>
          ) : null}
        </div>
        <NotSaved />
        {/* Back where a citation or a link took the reader from, beside where they are (v34).
            At the end of this side, so the page control stays where it is when they come (56.0). */}
        {canGoBack && backPage > 0 && onGoBack && (
          <Button
            variant="ghost"
            size="md"
            icon
            className="toolbar-btn toolbar-back"
            onClick={onGoBack}
            title={`${t("toast.backToPage", { page: backPage })} (Alt←)`}
            aria-label={t("toast.backToPage", { page: backPage })}
          >
            <Undo2 size={14} aria-hidden />
          </Button>
        )}
        {/* Forward, after going back: what the canvas's jump pill carried, now beside Back (39.0). */}
        {canGoForward && forwardPage > 0 && onGoForward && (
          <Button
            variant="ghost"
            size="md"
            icon
            className="toolbar-btn toolbar-back"
            onClick={onGoForward}
            title={`${t("preview.forwardToPage", { page: forwardPage })} (Alt→)`}
            aria-label={t("preview.forwardToPage", { page: forwardPage })}
          >
            <Redo2 size={14} aria-hidden />
          </Button>
        )}
      </div>

      <div className="preview-toolbar-center" {...drag}>
        <PageNav
          page={page}
          totalPages={totalPages}
          pageLabels={pageLabels}
          onPageChange={onPageChange}
          onStepPage={onStepPage}
          paired={zoom === "two-page"}
          zoom={<ZoomReadout pages={totalPages} zoom={zoom} zoomScale={zoomScale} onZoomChange={onZoomChange} />}
        />
      </div>

      <div className="toolbar-right" {...drag}>
        {chrome?.agentOpen && (
          <Tabs
            className="panel-tabs"
            items={[
              { id: "chat", label: t("record.tabChat") },
              {
                id: "record",
                label: t("record.tabRecord"),
                badge:
                  chrome.recordCount > 0 ? (
                    <span className="panel-tab-count">{chrome.recordCount}</span>
                  ) : undefined,
              },
            ]}
            value={chrome.panelTab}
            onChange={chrome.setPanelTab}
            // One panel switches its contents in place (ChatPanel).
            panelIds={{ chat: ASSISTANT_PANEL_ID, record: ASSISTANT_PANEL_ID }}
          />
        )}
        <div className="header-actions">
          {/* The conversation, one press away while the answers sit in the margin (38.0): until
              then its only way in was a row inside ⋯, and a first-time reader never found it.
              A toggle since 39.0, so the ⋯ row that hid the panel could go. */}
          {chrome && (
            <Button
              variant="ghost" size="md" icon
              className="toolbar-btn header-show-agent"
              aria-pressed={chrome.agentOpen}
              onClick={chrome.onToggleAgent}
              aria-label={chrome.agentOpen ? t("agent.hidePanel") : t("agent.showPanel")}
              title={`${chrome.agentOpen ? t("agent.hidePanel") : t("agent.showPanel")} (${mod}\\)`}
            >
              {chrome.agentOpen ? <PanelRightClose size={16} aria-hidden /> : <PanelRightOpen size={16} aria-hidden />}
            </Button>
          )}
          <Button
            ref={moreBtnRef}
            variant="ghost" size="md" icon
            aria-pressed={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
            aria-label={t("agent.more")}
            title={t("agent.more")}
            aria-expanded={menuOpen}
          >
            <MoreHorizontal size={16} />
          </Button>
          <AnchoredMenu
            open={menuOpen}
            onClose={close}
            anchorRef={moreBtnRef}
            className="anchored-popover"
          >
            {/* What has no other home (39.0), and Find, which had none but its key (60.0): the sidebar and the assistant have
                header buttons, zoom is the page pill, the pages left to read are on the reading line. */}
            <ListRow
              role="menuitem"
              data-command="search-doc"
              label={t("nativeMenu.search-doc")}
              trailing={<kbd>{mod + "F"}</kbd>}
              onClick={run(() => requestOpenDocSearch())}
            />
            {onToggleRegionMode && (
              <ListRow
                role="menuitem"
                data-command="region"
                label={t("marks.regionMode")}
                active={!!regionMode}
                onClick={run(onToggleRegionMode)}
              />
            )}
            {chrome && (
              <>
                <ListRow
                  role="menuitem"
                  data-command="export"
                  label={t("agent.export")}
                  onClick={run(chrome.onOpenExport)}
                />
                <ListRow
                  role="menuitem"
                  data-command="clear-chat"
                  className="danger"
                  label={t("agent.clear")}
                  onClick={run(chrome.onClearChat)}
                  disabled={chrome.busy || !chrome.hasMessages}
                />
                <div className="zoom-menu-divider" role="separator" />
                {chrome.onOpenPalette && (
                  <ListRow
                    role="menuitem"
                    data-command="palette"
                    label={t("commands.allCommands")}
                    trailing={<kbd>{mod + "K"}</kbd>}
                    onClick={run(chrome.onOpenPalette)}
                  />
                )}
                {chrome.onOpenSettings && (
                  <ListRow
                    role="menuitem"
                    data-command="settings"
                    label={t("settings.title")}
                    trailing={<kbd>{mod + ","}</kbd>}
                    onClick={run(chrome.onOpenSettings)}
                  />
                )}
              </>
            )}
          </AnchoredMenu>
        </div>
      </div>
      <PopupMenuFallback menu={fileMenu} onClose={() => setFileMenu(null)} />
    </header>
  );
}
