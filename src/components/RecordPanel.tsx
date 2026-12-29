import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Crosshair,
  MoreHorizontal,
  FlaskConical,
  StickyNote,
  LayoutList,
  MessageSquare,
  Pencil,
  Sparkles,
  Table2,
  Trash2,
  Undo2,
  User,
} from "lucide-react";
import { markdownToPlainText } from "../lib/markdown-text";
import { hasFormula } from "../lib/plain-formula";
import { recordLevel } from "../lib/trust-level";
import { setHoveredHighlight } from "../lib/hover-highlight";
import { longKey, longText, shortKey } from "../lib/trust-text";
import { useI18n } from "../i18n";
import { useOptionalToast } from "../hooks/useToast";
import {
  confirmFinding,
  confirmFindingsBatch,
  confirmationSnapshot,
  getFindings,
  isSuperseded,
  removeFinding,
  restoreConfirmations,
  setFindingClaim,
  setFindingStruck,
  type Finding,
} from "../lib/finding-store";
import { setDraft, useDraft } from "../lib/drafts";
import {
  cachedPlacement,
  placementsRevision,
  subscribePlacements,
} from "../lib/finding-anchors";
import { getMarks, marksAreStale, removeAssistantMarks, removeMark, restoreMark, restoreMarks, type Mark } from "../lib/mark-store";
import { useFindingPlacement } from "../hooks/useFindingPlacement";
import { trustNeedsReader, trustOf, type Trust } from "../lib/finding-trust";
import { findingsToCsv, findingsToJson } from "../lib/playbooks";
import { PlaybookBar } from "./PlaybookBar";
import { ChecklistTaskStrip } from "./ChecklistTaskStrip";

const noPages = () => [];
import { saveTextFile } from "../lib/save-markdown";
import { Button } from "./ui/Button";
import { AnchoredMenu } from "./AnchoredMenu";
import { ListRow } from "./ui/ListRow";
import { EmptyState } from "./EmptyState";
import { Input } from "./ui/Field";
import { Markdown } from "./Markdown";
import type { ChecklistTask } from "../lib/checklist-task";

interface RecordPanelProps {
  path: string;
  /** Changes when this document's record does, so the list re-reads it. */
  revision: number;
  currentPage: number;
  /** Some entries were written against a different version of this file. */
  stale: boolean;
  /** The open file's stamp, so each entry can say whether it is one of those. */
  stamp?: string;
  totalPages?: number;
  onJumpToPage: (page: number) => void;
  /** Show this claim where it was found: turn there and light it up. */
  onRevealFinding?: (id: string, page: number) => void;
  /** Turn to this mark and open its note. */
  onSelectMark?: (page: number, id: string) => void;
  /** Show the answer an entry was kept from. */
  onRevealMessage?: (messageId: string) => void;
  /**
   * Whether that answer is still in the conversation. A cleared or pruned
   * chat has no answer to go back to, and a button that does nothing is
   * worse than none (16.0, B20).
   */
  hasMessage?: (messageId: string) => boolean;
  /** Dispatch a structured Playbook or Draft-from-Record prompt to Chat (42.0). */
  onRunPrompt?: (prompt: string, opts?: { checklist?: boolean }) => void;
  /** A run is going (46.0): a checklist task's Continue waits for it. */
  busy?: boolean;
  /** A prompt sent now would be refused, not steered (47.1.0): the playbooks wait. */
  sendBlocked?: boolean;
  /** Pages the answers since a time read: what a checklist task covered (46.0). */
  pagesRead?: (task: ChecklistTask) => number[];
}

type RecordFilterMode = "all" | "check" | "risk" | "confirmed";

/** Entries the record shows before it offers search and status filters (45.0): about a screen. */
export const RECORD_FILTER_MIN = 8;

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Who an entry is by, as its byline says it (v42.1: samples and PDF notes are neither of the two). */
export function bylineLabel(
  finding: Pick<Finding, "author" | "origin" | "originAuthor">,
  t: Translate,
): string {
  if (finding.origin === "sample") return t("record.bySample");
  if (finding.origin === "pdf-annotation") {
    return finding.originAuthor
      ? t("record.byAnnotationAuthor", { author: finding.originAuthor })
      : t("record.byAnnotation");
  }
  return finding.author === "reader" ? t("record.byReader") : t("record.byAssistant");
}

/** A claim's formula is drawn as the answer it was kept from drew it (58.0); the rest stays plain. */
const claimText = (claim: string) => (hasFormula(claim) ? <Markdown>{claim}</Markdown> : markdownToPlainText(claim));

type RecordViewMode = "list" | "matrix";

const EXIT_DURATION_MS = 160;
const ENTRY_TRANSITION = "opacity 160ms ease-out, transform 160ms ease-out";

/** A verdict in the words' own tone: what asks for the reader is amber, the rest is plain. */
const VERDICT_TONE: Record<string, string> = { risk: "check", missing: "check" };

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Lightweight zero-dependency arrival/exit list transition replacing `motion/react`
 * (`-142.8 KB` minified JS) while honouring `prefers-reduced-motion` identically (30.0).
 */
function AnimatedList<T>({
  items,
  keyOf,
  renderItem,
}: {
  items: readonly T[];
  keyOf: (item: T) => string;
  renderItem: (item: T, style: CSSProperties | undefined) => ReactNode;
}) {
  const reduced = prefersReducedMotion();
  // What the list showed last, what has finished arriving, and what is leaving —
  // state adjusted while rendering when `items` changes (47.0), where refs written
  // during render kept the React Compiler off the whole panel.
  const [shown, setShown] = useState(() => {
    const initial = new Set(items.map(keyOf));
    return { prev: items, settled: initial, exiting: new Map<string, { item: T; index: number }>() };
  });
  if (shown.prev !== items) {
    const currentKeys = new Set(items.map(keyOf));
    if (reduced) {
      setShown({ prev: items, settled: currentKeys, exiting: new Map() });
    } else {
      const exiting = new Map(shown.exiting);
      const settled = new Set(shown.settled);
      for (const k of currentKeys) exiting.delete(k);
      shown.prev.forEach((prevItem, idx) => {
        const k = keyOf(prevItem);
        if (!currentKeys.has(k) && !exiting.has(k)) {
          exiting.set(k, { item: prevItem, index: idx });
          settled.delete(k);
        }
      });
      setShown({ prev: items, settled, exiting });
    }
  }

  const { settled, exiting } = shown;
  useEffect(() => {
    if (reduced) return;
    const entering: string[] = [];
    for (const item of items) {
      const k = keyOf(item);
      if (!settled.has(k)) entering.push(k);
    }
    let rafId: number | undefined;
    if (entering.length > 0) {
      rafId = requestAnimationFrame(() => {
        setShown((s) => ({ ...s, settled: new Set([...s.settled, ...entering]) }));
      });
    }
    let exitTimer: number | undefined;
    if (exiting.size > 0) {
      exitTimer = window.setTimeout(() => {
        setShown((s) => (s.exiting.size === 0 ? s : { ...s, exiting: new Map() }));
      }, EXIT_DURATION_MS);
    }
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      if (exitTimer !== undefined) window.clearTimeout(exitTimer);
    };
  }, [reduced, items, keyOf, settled, exiting]);

  if (reduced) {
    return <>{items.map((item) => renderItem(item, undefined))}</>;
  }

  const combined: Array<{ item: T; phase: "steady" | "enter" | "exit" }> = items.map((item) => ({
    item,
    phase: settled.has(keyOf(item)) ? "steady" : "enter",
  }));
  const exits = [...exiting.values()].sort((a, b) => a.index - b.index);
  for (const ex of exits) {
    const at = Math.min(combined.length, Math.max(0, ex.index));
    combined.splice(at, 0, { item: ex.item, phase: "exit" });
  }

  return (
    <>
      {combined.map(({ item, phase }) => {
        const style: CSSProperties | undefined =
          phase === "enter"
            ? { opacity: 0, transform: "translateY(4px)", transition: ENTRY_TRANSITION }
            : phase === "exit"
              ? {
                  opacity: 0,
                  transform: "translateY(-4px)",
                  transition: ENTRY_TRANSITION,
                  pointerEvents: "none",
                }
              : { transition: ENTRY_TRANSITION };
        return renderItem(item, phase === "steady" ? undefined : style);
      })}
    </>
  );
}

/**
 * What is known about this document, at a width that can hold it.
 *
 * 9.0 put this in the page sidebar, next to marks. That column is 160px and
 * sized for a thumbnail of a page; a finding is prose, and its claims wrapped
 * to four or five lines there. It cannot be widened at a 900px window without
 * pushing the preview toolbar back into the overlap 8.1.6 fixed.
 *
 * So the record lives here instead, in the assistant column — 360px at its
 * narrowest, 480 at its widest. That is what "the primary surface, with the
 * transcript one tab away" meant in the 9.0 design; putting it in the sidebar
 * was the mistake, and this corrects it. Marks stay where the reader made
 * them, and the page sidebar goes back to being about the page.
 *
 * ONE TRUST LINE PER ENTRY, since 12.0. Before, an entry could be flagged by
 * a banner over the whole list (the file changed), by a warning under it (the
 * wording is not on the page), or by nothing at all, and the model was told
 * something else again. Now `trustOf` decides once, the line under each entry
 * says what it decided, and the same answer goes into the record note and the
 * exported brief. Where the reader can settle it — a page the app could not
 * read, a file that changed — the line carries the one control that does.
 */
export const RecordPanel = memo(function RecordPanel({
  path,
  revision,
  currentPage,
  stale,
  stamp = "",
  totalPages = 0,
  onJumpToPage,
  onRevealFinding,
  onSelectMark,
  onRevealMessage,
  hasMessage,
  onRunPrompt,
  busy = false,
  sendBlocked = false,
  pagesRead,
}: RecordPanelProps) {
  const { t } = useI18n();
  const toast = useOptionalToast();
  const [filter, setFilter] = useState("");
  const [thisPageOnly, setThisPageOnly] = useState(false);
  const [filterMode, setFilterMode] = useState<RecordFilterMode>("all");
  const [exportOpen, setExportOpen] = useState(false);
  const exportBtnRef = useRef<HTMLButtonElement>(null);
  const [viewMode, setViewMode] = useState<RecordViewMode>("list");

  const all = useMemo(() => getFindings(path, revision), [path, revision]);

  const placementRev = useSyncExternalStore(subscribePlacements, placementsRevision);

  const { rows, total, hasControls, filtering, shownMarks, activeList, unconfirmedLocatedIds, hasStructured } = useMemo(() => {
    const allFindings = all;
    const allMarks = getMarks(path, revision);
    const active = allFindings.filter((f) => !f.struck && !isSuperseded(allFindings, f.id));
    const structured = active.some((f) => Boolean(f.group || f.key || f.verdict || f.value));
    // "Confirm N shown" acts on the rows the reader can see, and only on those
    // whose quote was found on the cited page of THIS file (v42.1). 42.0 took
    // every active entry, filtered out or not, and restamped stale ones as if
    // they had been re-checked.
    const confirmableIn = (list: readonly Finding[]) =>
      list
        .filter((f) => {
          if (f.confirmedAt || f.struck || isSuperseded(allFindings, f.id)) return false;
          const placement = cachedPlacement(path, f.id, placementRev);
          return trustOf(f, { stamp, totalPages, all: allFindings, placement }) === "located";
        })
        .map((f) => f.id);
    const unconfirmedLocated = confirmableIn(active);

    if (allFindings.length === 0 && allMarks.length === 0) {
      return {
        rows: allFindings,
        total: 0,
        hasControls: false,
        filtering: false,
        shownMarks: allMarks,
        activeList: active,
        unconfirmedLocatedIds: unconfirmedLocated,
        hasStructured: structured,
      };
    }
    let shown = allFindings;
    let marksFiltered = allMarks;
    if (thisPageOnly) {
      shown = shown.filter((f) => f.pages.includes(currentPage));
      marksFiltered = marksFiltered.filter((m) => m.page === currentPage);
    }
    if (filterMode !== "all") {
      shown = shown.filter((f) => {
        const placement = cachedPlacement(path, f.id);
        const trust = trustOf(f, { stamp, totalPages, all: allFindings, placement });
        if (filterMode === "confirmed") return trust === "confirmed";
        if (filterMode === "risk") return f.verdict === "risk" || f.verdict === "missing";
        if (filterMode === "check") return trustNeedsReader(trust) || trust === "unlocated";
        return true;
      });
    }
    const needle = filter.trim().normalize("NFC").toLowerCase();
    if (needle) {
      shown = shown.filter((f) =>
        `${f.group ?? ""}\n${f.key ?? ""}\n${f.value ?? ""}\n${f.claim}\n${f.evidence}\n${f.why ?? ""}\n${f.body ?? ""}`
          .normalize("NFC")
          .toLowerCase()
          .includes(needle),
      );
      marksFiltered = marksFiltered.filter((m) =>
        `${m.note}\n${m.text}`
          .normalize("NFC")
          .toLowerCase()
          .includes(needle),
      );
    }
    return {
      rows: shown,
      total: allFindings.length,
      hasControls: allFindings.length > 0 || allMarks.length > 1,
      // Search and the status chips come in once the record outgrows a screen
      // (45.0), and stay while one of them is narrowing it.
      filtering: allFindings.length + allMarks.length > RECORD_FILTER_MIN || needle !== "" || filterMode !== "all",
      shownMarks: marksFiltered,
      activeList: active,
      unconfirmedLocatedIds: confirmableIn(shown),
      hasStructured: structured,
    };
  }, [path, revision, placementRev, all, filter, thisPageOnly, filterMode, currentPage, stamp, totalPages]);

  const exportStructured = async (format: "csv" | "json") => {
    const targetRows = rows.filter((f) => !f.struck && !isSuperseded(all, f.id));
    if (targetRows.length === 0) return;
    const base = (path.split(/[/\\]/).pop() ?? "record").replace(/\.[^.]+$/, "");
    const payload = targetRows.map((finding) => {
      const placement = cachedPlacement(path, finding.id);
      const trust = trustOf(finding, { stamp, totalPages, all, placement });
      return { finding, trust, trustLabel: t(shortKey(trust)) };
    });
    const content =
      format === "csv"
        ? findingsToCsv(payload, {
            group: t("record.colGroup"),
            key: t("record.colItem"),
            verdict: t("record.colVerdict"),
            value: t("record.colValue"),
            claim: t("record.claimLabel"),
            pages: t("record.colPages"),
            evidence: t("record.colEvidence"),
            status: t("table.checked"),
            verdicts: {
              ok: t("record.verdict.ok"),
              risk: t("record.verdict.risk"),
              missing: t("record.verdict.missing"),
              info: t("record.verdict.info"),
            },
          })
        : findingsToJson(payload);
    try {
      const saved = await saveTextFile(
        content,
        `${base}-record.${format}`,
        format.toUpperCase(),
        [format],
      );
      if (saved) toast?.showToast(t("record.exportedToast", { format: format.toUpperCase() }), "success");
    } catch {
      toast?.showToast(t("toast.exportFailed"), "error");
    }
  };

  return (
    <div className="record-panel">
      {onRunPrompt && (
        <ChecklistTaskStrip
          path={path}
          totalPages={totalPages}
          stamp={stamp}
          busy={busy}
          pagesRead={pagesRead ?? noPages}
          onRunPrompt={onRunPrompt}
        />
      )}
      {onRunPrompt && (
        <PlaybookBar path={path} hasEntries={activeList.length > 0} disabled={sendBlocked} onRunPrompt={onRunPrompt} />
      )}

      {hasControls && (
        <div className="record-controls">
          {filtering && (
          <Input
            type="search"
            size="sm"
            className="record-filter"
            value={filter}
            placeholder={t("record.filterPlaceholder")}
            aria-label={t("record.filterPlaceholder")}
            onChange={(e) => setFilter(e.target.value)}
          />
          )}
          <Button
            variant={thisPageOnly ? "secondary" : "ghost"}
            size="sm"
            className="record-page-toggle"
            aria-pressed={thisPageOnly}
            onClick={() => setThisPageOnly((v) => !v)}
          >
            {t("record.thisPage", { page: currentPage })}
          </Button>
          {total > 0 && (
            <Button
              variant="ghost"
              size="sm"
              icon
              className="record-view-toggle"
              title={viewMode === "matrix" ? t("record.viewList") : t("record.viewMatrix")}
              aria-label={viewMode === "matrix" ? t("record.viewList") : t("record.viewMatrix")}
              aria-pressed={viewMode === "matrix"}
              onClick={() => setViewMode((v) => (v === "matrix" ? "list" : "matrix"))}
            >
              {viewMode === "matrix" ? <LayoutList size={14} /> : <Table2 size={14} />}
            </Button>
          )}
          {total > 0 && (
          <div className="record-batch-actions">
            {unconfirmedLocatedIds.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="record-mini-btn"
                title={t("record.confirmAll")}
                onClick={() => {
                  const ids = unconfirmedLocatedIds;
                  const before = confirmationSnapshot(path, ids);
                  const n = confirmFindingsBatch(path, ids, stamp || undefined);
                  if (n > 0) {
                    toast?.showToast(t("record.confirmedBatchToast", { count: n }), "success", {
                      label: t("nativeMenu.undo"),
                      onClick: () => {
                        restoreConfirmations(path, before);
                      },
                    });
                  }
                }}
              >
                <CheckCheck size={12} aria-hidden />
                {t("record.confirmAllShort", { count: unconfirmedLocatedIds.length })}
              </Button>
            )}
            {/* Export is a menu, not two buttons (45.0): it is used once in a
                while, and the bar is for reading the record. */}
            {activeList.length > 0 && (
              <>
                <Button
                  ref={exportBtnRef}
                  variant="ghost"
                  size="sm"
                  icon
                  className="record-mini-btn"
                  aria-haspopup="menu"
                  aria-expanded={exportOpen}
                  title={t("commands.export")}
                  aria-label={t("commands.export")}
                  onClick={() => setExportOpen((o) => !o)}
                >
                  <MoreHorizontal size={14} aria-hidden />
                </Button>
                <AnchoredMenu
                  open={exportOpen}
                  onClose={() => setExportOpen(false)}
                  anchorRef={exportBtnRef}
                  className="anchored-popover"
                  align="end"
                >
                  <ListRow
                    role="menuitem"
                    label={t("record.exportCsv")}
                    onClick={() => { setExportOpen(false); void exportStructured("csv"); }}
                  />
                  <ListRow
                    role="menuitem"
                    label={t("record.exportJson")}
                    onClick={() => { setExportOpen(false); void exportStructured("json"); }}
                  />
                </AnchoredMenu>
              </>
            )}
          </div>
          )}
        </div>
      )}

      {total > 0 && filtering && (
          <div className="record-filter-chips" role="group" aria-label={t("record.filterByStatus")}>
            {(["all", "check", "risk", "confirmed"] as const).map((mode) => (
              // raw-button: compact status filter pill inside RecordPanel
              <button
                key={mode}
                type="button"
                className={`chip record-filter-chip${filterMode === mode ? " active" : ""}`}
                aria-pressed={filterMode === mode}
                onClick={() => setFilterMode(mode)}
              >
                {t(`record.filter.${mode}`)}
              </button>
            ))}
          </div>
      )}

      {total === 0 && getMarks(path, revision).length === 0 ? (
        <EmptyState variant="inline" className="record-empty">
          <p>{t("record.empty")}</p>
          <p className="record-empty-hint">{t("record.emptyHint")}</p>
        </EmptyState>
      ) : (
        <>
          {stale && <p className="mark-stale-note">{t("record.staleFile")}</p>}
          {rows.length === 0 && shownMarks.length === 0 ? (
            <EmptyState variant="inline" className="record-none">{t("record.noMatch")}</EmptyState>
          ) : (
            rows.length > 0 &&
            (viewMode === "matrix" ? (
              <RecordMatrixTable
                path={path}
                rows={rows}
                all={all}
                stamp={stamp}
                totalPages={totalPages}
                hasStructured={hasStructured}
                onJumpToPage={onJumpToPage}
                onRevealFinding={onRevealFinding}
              />
            ) : (
              <ul className="record-list">
                <AnimatedList
                  items={rows}
                  keyOf={(finding) => finding.id}
                  renderItem={(finding, motionStyle) => (
                    <RecordEntry
                      key={finding.id}
                      path={path}
                      finding={finding}
                      all={all}
                      stamp={stamp}
                      totalPages={totalPages}
                      currentPage={currentPage}
                      motionStyle={motionStyle}
                      onJumpToPage={onJumpToPage}
                      onRevealFinding={onRevealFinding}
                      onRevealMessage={onRevealMessage}
                      hasMessage={hasMessage}
                    />
                  )}
                />
              </ul>
            ))
          )}
        </>
      )}

      {shownMarks.length > 0 && (
        <MarksSection
          path={path}
          marks={shownMarks}
          stamp={stamp}
          currentPage={currentPage}
          onSelectMark={onSelectMark}
          onJumpToPage={onJumpToPage}
        />
      )}
    </div>
  );
});

function RecordMatrixTable({
  path,
  rows,
  all,
  stamp,
  totalPages,
  hasStructured,
  onJumpToPage,
  onRevealFinding,
}: {
  path: string;
  rows: readonly Finding[];
  all: readonly Finding[];
  stamp: string;
  totalPages: number;
  hasStructured: boolean;
  onJumpToPage: (page: number) => void;
  onRevealFinding?: (id: string, page: number) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="record-matrix-wrap">
      <table className="record-matrix-table">
        <thead>
          <tr>
            {hasStructured && <th>{t("record.colItem")}</th>}
            <th>{hasStructured ? t("record.colValue") : t("record.claimLabel")}</th>
            <th>{t("record.colPages")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((finding) => (
            <RecordMatrixRow
              key={finding.id}
              path={path}
              finding={finding}
              all={all}
              stamp={stamp}
              totalPages={totalPages}
              hasStructured={hasStructured}
              onJumpToPage={onJumpToPage}
              onRevealFinding={onRevealFinding}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RecordMatrixRow({
  path,
  finding,
  all,
  stamp,
  totalPages,
  hasStructured,
  onJumpToPage,
  onRevealFinding,
}: {
  path: string;
  finding: Finding;
  all: readonly Finding[];
  stamp: string;
  totalPages: number;
  hasStructured: boolean;
  onJumpToPage: (page: number) => void;
  onRevealFinding?: (id: string, page: number) => void;
}) {
  const { t } = useI18n();
  const placement = useFindingPlacement(path, finding);
  const trust = trustOf(finding, { stamp, totalPages, all, placement });
  const level = recordLevel(trust);
  const inactive = trust === "retracted";
  const page = placement?.status === "located" || placement?.status === "mismatch"
    ? placement.anchor.page
    : finding.pages[0]!;

  return (
    <tr
      className={`record-matrix-row${inactive ? " record-entry-inactive" : ""}`}
      data-level={level}
      onMouseEnter={() => {
        if (!inactive) setHoveredHighlight({ kind: "finding", path, id: finding.id });
      }}
      onMouseLeave={() => setHoveredHighlight(null)}
    >
      {hasStructured && (
        <td className="record-matrix-key">
          {finding.group && <span>{finding.group}</span>}
          <span className="record-matrix-field">{finding.key || t("record.noKey")}</span>
          {finding.verdict && (
            <span className={`chip tone-${VERDICT_TONE[finding.verdict] ?? "none"}`}>
              {t(`record.verdict.${finding.verdict}`)}
            </span>
          )}
        </td>
      )}
      <td className="record-matrix-val">
        {finding.value && <strong className="record-matrix-short">{finding.value}</strong>}
        <span className="record-matrix-claim">{claimText(finding.claim)}</span>
      </td>
      <td className="record-matrix-page">
        {/* raw-button: compact page jump button inside the extraction matrix */}
        <button
          type="button"
          className={`chip tone-${level}`}
          title={t(longKey(trust), { page })}
          onClick={() =>
            onRevealFinding ? onRevealFinding(finding.id, page) : onJumpToPage(page)
          }
        >
          {t("record.pageShort", { page })}
        </button>
      </td>
    </tr>
  );
}

/**
 * The reader's marks, as the document's other half of its ledger.
 *
 * One row per mark: what it says (or the note, which is what a region mark
 * often has), the page, and Delete. Jumping to a mark turns to its page and
 * opens the note card, which is where it can be written on — the same two
 * actions the mark's own row in the page sidebar had, and the reason they were
 * worth keeping when the sidebar tab went.
 */
function MarksSection({
  path,
  marks,
  stamp,
  currentPage,
  onSelectMark,
  onJumpToPage,
}: {
  path: string;
  marks: readonly Mark[];
  stamp: string;
  currentPage: number;
  onSelectMark?: (page: number, id: string) => void;
  onJumpToPage: (page: number) => void;
}) {
  const { t } = useI18n();
  const toast = useOptionalToast();
  // Marks whose words were not surely found in this version of the file (55.0). Unlike the
  // page index, which is discarded when the file changes because it can be recomputed, the
  // reader's own marks are kept where they were, and the snapshot still says what was marked.
  const stale = marksAreStale(path, stamp);
  const assistantMarks = marks.filter((m) => m.origin === "assistant").length;
  return (
    <section className="record-marks" aria-label={t("preview.marks")}>
      <div className="record-marks-head">
        <h3 className="section-label">{t("preview.marks")}</h3>
        {/* What the assistant marked goes in one step, undoable (45.0). */}
        {assistantMarks > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="record-mini-btn"
            onClick={() => {
              const removed = removeAssistantMarks(path);
              if (removed.length > 0) {
                toast?.showToast(t("marks.assistantCleared", { count: removed.length }), "default", {
                  label: t("nativeMenu.undo"),
                  // These marks back, not the latest change: the reader may have marked something since.
                  onClick: () => restoreMarks(path, removed),
                });
              }
            }}
          >
            {t("marks.clearAssistant")}
          </Button>
        )}
      </div>
      {stale && <p className="mark-stale-note">{t("marks.staleFile")}</p>}
      <ul className="record-mark-list">
        {/* Added and deleted the same way the findings above are: the list is
            one ledger, and both halves move alike. */}
        <AnimatedList
          items={marks}
          keyOf={(mark) => mark.id}
          renderItem={(mark, motionStyle) => (
            <li
              key={mark.id}
              className="record-mark"
              style={motionStyle}
              onMouseEnter={() => setHoveredHighlight({ kind: "mark", path, id: mark.id })}
              onMouseLeave={() => setHoveredHighlight(null)}
            >
              <Button
                variant="ghost"
                size="sm"
                className={`record-mark-row${stamp && mark.stamp !== stamp ? " record-mark-unplaced" : ""}`}
                title={[mark.note, stamp && mark.stamp !== stamp && mark.note ? mark.text : ""].filter(Boolean).join("\n") || mark.text || t("marks.noText")}
                onClick={() =>
                  onSelectMark ? onSelectMark(mark.page, mark.id) : onJumpToPage(mark.page)
                }
              >
                {mark.origin === "assistant" && (
                  <span className="record-mark-origin">{t("marks.byAssistant")}</span>
                )}
                <span className="record-mark-text">
                  {mark.note || mark.text || t("marks.noText")}
                </span>
                <span
                  className={`record-mark-page${mark.page === currentPage ? " record-mark-here" : ""}`}
                >
                  {mark.page}
                </span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon
                className="record-mark-delete"
                title={t("marks.delete")}
                aria-label={t("marks.delete")}
                onClick={() => {
                  setHoveredHighlight(null);
                  removeMark(path, mark.id);
                  toast?.showToast(t("toast.markDeleted"), "default", {
                    label: t("nativeMenu.undo"),
                    onClick: () => {
                      restoreMark(path, mark);
                    },
                  });
                }}
              >
                <Trash2 size={13} />
              </Button>
            </li>
          )}
        />
      </ul>
    </section>
  );
}

/**
 * One entry, and the pages it came from.
 *
 * The pages are controls, not decoration: a claim the reader cannot trace back
 * to the text is the failure this record has to avoid, and the assistant is
 * told these again on the next question.
 */
function RecordEntry({
  path,
  finding,
  all,
  stamp,
  totalPages,
  currentPage,
  motionStyle,
  onJumpToPage,
  onRevealFinding,
  onRevealMessage,
  hasMessage,
}: {
  path: string;
  finding: Finding;
  all: readonly Finding[];
  stamp: string;
  totalPages: number;
  currentPage: number;
  motionStyle?: CSSProperties;
  onJumpToPage: (page: number) => void;
  onRevealFinding?: (id: string, page: number) => void;
  onRevealMessage?: (messageId: string) => void;
  hasMessage?: (messageId: string) => boolean;
}) {
  const { t } = useI18n();
  const placement = useFindingPlacement(path, finding);
  const [showBody, setShowBody] = useState(false);
  /** The reader opened the form here. It is open too where they left it with something typed (57.0). */
  const [opened, setOpened] = useState(false);
  const kept = useDraft(path, "claim", finding.id);
  const editing = opened || kept !== undefined;
  const draft = kept ?? finding.claim;
  const keep = (text: string | undefined) => setDraft(path, "claim", text === finding.claim ? undefined : text, finding.id);
  const close = () => {
    setOpened(false);
    keep(undefined);
  };
  const struck = Boolean(finding.struck);
  const byReader = finding.author === "reader";
  const trust: Trust = trustOf(finding, { stamp, totalPages, all, placement });
  const inactive = trust === "retracted";
  const superseded = all.some((f) => f.supersedes === finding.id);

  const submitEdit = () => {
    setFindingClaim(path, finding.id, draft, stamp || undefined);
    close();
  };

  return (
    <li
      className={`record-entry ${inactive ? "record-entry-inactive" : ""}`}
      data-trust={trust}
      data-level={recordLevel(trust)}
      style={motionStyle}
      onMouseEnter={() => {
        if (!inactive) setHoveredHighlight({ kind: "finding", path, id: finding.id });
      }}
      onMouseLeave={() => setHoveredHighlight(null)}
    >
      {(finding.group || finding.key || finding.verdict || inactive) && <div className="record-entry-head">
        {(finding.group || finding.key) && (
          <span className="record-meta-tag">
            {[finding.group, finding.key].filter(Boolean).join(" · ")}
          </span>
        )}
        {finding.verdict && (
          <span className={`chip tone-${VERDICT_TONE[finding.verdict] ?? "none"}`}>
            {t(`record.verdict.${finding.verdict}`)}
          </span>
        )}
        {inactive && (
          <span className="record-state">
            {struck
              ? t("marks.struck")
              : superseded
                ? t("marks.replaced")
                : t(longKey("retracted"))}
          </span>
        )}
      </div>}
      <div className="record-entry-head record-entry-claim">
      {editing ? (
        <form
          className="record-edit-form"
          onSubmit={(e) => {
            e.preventDefault();
            submitEdit();
          }}
        >
          <Input
            size="sm"
            value={draft}
            aria-label={t("record.claimLabel")}
            autoFocus={opened}
            onChange={(e) => {
              setOpened(true);
              keep(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") close();
            }}
          />
          <div className="record-edit-actions">
            <Button type="submit" variant="secondary" size="sm" disabled={!draft.trim()}>
              {t("record.saveClaim")}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="record-claim">{claimText(finding.claim)}</div>
      )}
        {!inactive && !editing && (
          <Button
            variant="ghost"
            size="sm"
            icon
            className="record-edit"
            title={t("record.editClaim")}
            aria-label={t("record.editClaim")}
            onClick={() => setOpened(true)}
          >
            <Pencil size={13} />
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon
          className="record-strike"
          title={struck ? t("marks.unstrike") : t("marks.strike")}
          aria-label={struck ? t("marks.unstrike") : t("marks.strike")}
          onClick={() => {
            setHoveredHighlight(null);
            setFindingStruck(path, finding.id, !struck);
          }}
        >
          <Undo2 size={13} />
        </Button>
        {inactive && (
          <Button
            variant="ghost"
            size="sm"
            icon
            className="record-mark-delete"
            title={t("record.deleteFinding")}
            aria-label={t("record.deleteFinding")}
            onClick={() => {
              setHoveredHighlight(null);
              keep(undefined);
              removeFinding(path, finding.id);
            }}
          >
            <Trash2 size={13} />
          </Button>
        )}
      </div>
      {finding.why && <p className="record-why">{finding.why}</p>}
      {finding.evidence && <p className="record-evidence">{finding.evidence}</p>}
      {finding.body && (
        <>
          <Button
            variant="link"
            size="sm"
            className="record-body-toggle"
            aria-expanded={showBody}
            onClick={() => setShowBody((v) => !v)}
          >
            {showBody ? <ChevronUp size={11} aria-hidden /> : <ChevronDown size={11} aria-hidden />}
            {showBody ? t("record.hideBody") : t("record.showBody")}
          </Button>
          {showBody && (
            <div className="record-body" aria-label={t("record.bodyOf")}>
              <Markdown>{finding.body}</Markdown>
            </div>
          )}
        </>
      )}
      {!inactive && (
        <TrustLine
          finding={finding}
          trust={trust}
          placement={placement}
          path={path}
          stamp={stamp}
        />
      )}
      {/* Who, where, and the way back: one line (58.0). It was three, and the page was in it twice. */}
      <div className="record-pages">
        <span className={`record-byline ${byReader ? "record-byline-reader" : ""}`}>
          {finding.origin === "sample" ? (
            <FlaskConical size={11} aria-hidden />
          ) : finding.origin === "pdf-annotation" ? (
            <StickyNote size={11} aria-hidden />
          ) : byReader ? (
            <User size={11} aria-hidden />
          ) : (
            <Sparkles size={11} aria-hidden />
          )}
          {bylineLabel(finding, t)}
        </span>
        {finding.pages.map((page) => {
          const found = trust === "located" && placement?.status === "located" && placement.anchor.page === page;
          return (
            <Button
              key={page}
              variant="ghost"
              size="sm"
              className={`record-page-chip${page === currentPage ? " here" : ""}`}
              title={found ? t(longKey("located"), { page }) : undefined}
              onClick={() => (found && onRevealFinding ? onRevealFinding(finding.id, page) : onJumpToPage(page))}
            >
              {found && <Crosshair size={11} aria-hidden />}
              {t("preview.pageTitle", { page })}
            </Button>
          );
        })}
        {finding.source && onRevealMessage && (hasMessage?.(finding.source.messageId) ?? true) && (
          <Button
            variant="ghost"
            size="sm"
            className="record-page-chip"
            onClick={() => onRevealMessage(finding.source!.messageId)}
          >
            <MessageSquare size={11} aria-hidden />
            {t("record.backToAnswer")}
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * The one line that says how far to trust this, and the one control that can
 * change it. Located: nothing, its page is a button to the passage. Anything the reader can
 * settle: "I checked this". Confirmed: the way back out.
 */
function TrustLine({
  finding,
  trust,
  placement,
  path,
  stamp,
}: {
  finding: Finding;
  trust: Trust;
  placement: ReturnType<typeof useFindingPlacement>;
  path: string;
  stamp: string;
}) {
  const { t, locale } = useI18n();
  if (trust === "confirmed") {
    return (
      <p className="record-locate record-locate-confirmed">
        <Check size={11} aria-hidden />
        {t(longKey("confirmed"))}
        <Button
          variant="link"
          size="sm"
          className="record-trust-action"
          onClick={() => confirmFinding(path, finding.id, false)}
        >
          {t("record.unconfirm")}
        </Button>
      </p>
    );
  }
  // Found on its page: the page below says so.
  if (trust === "retracted" || (trust === "located" && placement?.status === "located")) return null;
  // The level first, the reason after it — the same three words as the chips
  // in the answer, and the same sentence (16.0, one table of both).
  const level = recordLevel(trust);
  const doubtful = level === "check" || level === "notFound";
  // A mismatch names the numbers the claim states and the passage does not;
  // the reason is only given for a placement that has them (finding-trust.ts).
  const mismatch = placement?.status === "mismatch" ? placement : null;
  const text = longText(t, locale, trust, mismatch?.unstated, { page: mismatch?.anchor.page ?? finding.pages[0] ?? "" });
  return (
    <p className={`record-locate record-locate-said ${doubtful ? `tone-${level}` : "record-locate-unverified"}`}>
      {doubtful && <AlertTriangle size={11} aria-hidden />}
      {doubtful && <span className="record-level">{t(`level.${level}`)}</span>}
      {text}
      {trustNeedsReader(trust) && "\u2002"}
      {trustNeedsReader(trust) && (
        <Button
          variant="link"
          size="sm"
          className="record-trust-action"
          onClick={() => confirmFinding(path, finding.id, true, stamp || undefined)}
        >
          {t("record.confirm")}
        </Button>
      )}
    </p>
  );
}
