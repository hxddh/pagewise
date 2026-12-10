import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Crosshair,
  Download,
  FilePenLine,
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
import { recordLevel } from "../lib/trust-level";
import { setHoveredHighlight } from "../lib/hover-highlight";
import { longKey, shortKey } from "../lib/trust-text";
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
import {
  cachedPlacement,
  placeFinding,
  placementsRevision,
  subscribePlacements,
} from "../lib/finding-anchors";
import { getMarks, marksAreStale, removeMark, restoreMark, type Mark } from "../lib/mark-store";
import { useFindingPlacement } from "../hooks/useFindingPlacement";
import { trustNeedsReader, trustOf, type Trust } from "../lib/finding-trust";
import {
  BUILTIN_PLAYBOOKS,
  buildDraftFromRecordPrompt,
  buildPlaybookPrompt,
  findingsToCsv,
  findingsToJson,
  parseCustomPlaybook,
} from "../lib/playbooks";
import { saveTextFile } from "../lib/save-markdown";
import { Button } from "./ui/Button";
import { EmptyState } from "./EmptyState";
import { Input, TextArea } from "./ui/Field";
import { Markdown } from "./Markdown";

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
  onRunPrompt?: (prompt: string) => void;
}

type RecordFilterMode = "all" | "check" | "risk" | "confirmed";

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

/**
 * The entries a memo is drafted from, with their trust resolved first (v42.1).
 *
 * A placement nobody has looked up yet reads as `unverified`, and 42.0 drafted
 * from whatever the cache held at the click — so an entry the panel had not
 * placed yet went out with no check at all. Each is placed now, then judged.
 */
export async function draftEntriesFor(
  path: string,
  active: readonly Finding[],
  ctx: { stamp: string; totalPages: number; all: readonly Finding[] },
): Promise<Array<{ finding: Finding; trust: Trust }>> {
  const placed = await Promise.all(
    active.map(async (finding) => {
      const placement =
        cachedPlacement(path, finding.id) ?? (await placeFinding(path, finding).catch(() => null));
      return { finding, trust: trustOf(finding, { ...ctx, placement }) };
    }),
  );
  return placed.filter((e) => e.trust !== "retracted");
}
type RecordViewMode = "list" | "matrix";

const EXIT_DURATION_MS = 160;
const ENTRY_TRANSITION = "opacity 160ms ease-out, transform 160ms ease-out";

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
  const mountedRef = useRef(false);
  const seenRef = useRef<Set<string> | null>(null);
  const settledRef = useRef<Set<string> | null>(null);
  const prevItemsRef = useRef<readonly T[]>(items);
  const exitingRef = useRef<Map<string, { item: T; index: number }>>(new Map());
  const [, setTick] = useState(0);

  if (!seenRef.current) {
    const initial = new Set(items.map(keyOf));
    seenRef.current = new Set(initial);
    settledRef.current = new Set(initial);
  }

  const currentKeys = new Set(items.map(keyOf));
  if (reduced) {
    exitingRef.current.clear();
    seenRef.current = new Set(currentKeys);
    settledRef.current = new Set(currentKeys);
    prevItemsRef.current = items;
  } else if (mountedRef.current) {
    for (const k of currentKeys) exitingRef.current.delete(k);
    prevItemsRef.current.forEach((prevItem, idx) => {
      const k = keyOf(prevItem);
      if (!currentKeys.has(k) && !exitingRef.current.has(k)) {
        exitingRef.current.set(k, { item: prevItem, index: idx });
        seenRef.current?.delete(k);
        settledRef.current?.delete(k);
      }
    });
    for (const k of currentKeys) seenRef.current.add(k);
    prevItemsRef.current = items;
  }

  useEffect(() => {
    mountedRef.current = true;
  }, []);

  useEffect(() => {
    if (reduced) return;
    const settled = settledRef.current!;
    const entering: string[] = [];
    for (const item of items) {
      const k = keyOf(item);
      if (!settled.has(k)) entering.push(k);
    }
    let rafId: number | undefined;
    if (entering.length > 0) {
      rafId = requestAnimationFrame(() => {
        for (const k of entering) settled.add(k);
        setTick((n) => n + 1);
      });
    }
    let exitTimer: number | undefined;
    if (exitingRef.current.size > 0) {
      exitTimer = window.setTimeout(() => {
        exitingRef.current.clear();
        setTick((n) => n + 1);
      }, EXIT_DURATION_MS);
    }
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      if (exitTimer !== undefined) window.clearTimeout(exitTimer);
    };
  });

  if (reduced) {
    return <>{items.map((item) => renderItem(item, undefined))}</>;
  }

  const combined: Array<{ item: T; phase: "steady" | "enter" | "exit" }> = items.map((item) => ({
    item,
    phase: settledRef.current!.has(keyOf(item)) ? "steady" : "enter",
  }));
  const exits = [...exitingRef.current.values()].sort((a, b) => a.index - b.index);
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
}: RecordPanelProps) {
  const { t, locale } = useI18n();
  const toast = useOptionalToast();
  const [filter, setFilter] = useState("");
  const [thisPageOnly, setThisPageOnly] = useState(false);
  const [filterMode, setFilterMode] = useState<RecordFilterMode>("all");
  const [viewMode, setViewMode] = useState<RecordViewMode>("list");
  const [playbooksOpen, setPlaybooksOpen] = useState(false);
  const [customChecklist, setCustomChecklist] = useState("");
  const [drafting, setDrafting] = useState(false);
  // A draft waits on placement lookups; it is sent only if the panel is still
  // mounted on the same document when they finish (switching documents or
  // closing the panel bumps the generation, so the stale draft is dropped).
  const draftGenRef = useRef(0);
  useEffect(() => {
    draftGenRef.current += 1;
    setDrafting(false);
    return () => {
      draftGenRef.current += 1;
    };
  }, [path]);

  const all = useMemo(() => {
    void revision;
    return getFindings(path);
  }, [path, revision]);

  const placementRev = useSyncExternalStore(subscribePlacements, placementsRevision);

  const { rows, total, hasControls, shownMarks, activeList, unconfirmedLocatedIds, hasStructured } = useMemo(() => {
    void revision;
    void placementRev;
    const allFindings = all;
    const allMarks = getMarks(path);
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
          const placement = cachedPlacement(path, f.id);
          return trustOf(f, { stamp, totalPages, all: allFindings, placement }) === "located";
        })
        .map((f) => f.id);
    const unconfirmedLocated = confirmableIn(active);

    if (allFindings.length === 0 && allMarks.length === 0) {
      return {
        rows: allFindings,
        total: 0,
        hasControls: false,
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

  const runCustomPlaybook = () => {
    const parsed = parseCustomPlaybook(customChecklist, undefined, locale);
    if (!parsed || !onRunPrompt) return;
    setPlaybooksOpen(false);
    setCustomChecklist("");
    onRunPrompt(buildPlaybookPrompt(parsed, locale));
  };

  return (
    <div className="record-panel">
      {onRunPrompt && (
        <div className="record-playbook-bar">
          <Button
            variant={playbooksOpen ? "secondary" : "ghost"}
            size="sm"
            className="record-playbook-toggle"
            aria-expanded={playbooksOpen}
            onClick={() => setPlaybooksOpen((v) => !v)}
          >
            <ClipboardList size={13} aria-hidden />
            {t("playbooks.title")}
          </Button>
          {activeList.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="record-draft-btn"
              disabled={drafting}
              onClick={() => {
                const gen = ++draftGenRef.current;
                setDrafting(true);
                void draftEntriesFor(path, activeList, { stamp, totalPages, all })
                  .then((draftEntries) => {
                    if (gen !== draftGenRef.current) return;
                    if (draftEntries.length > 0) {
                      onRunPrompt(buildDraftFromRecordPrompt(draftEntries, locale));
                    }
                  })
                  .finally(() => {
                    if (gen === draftGenRef.current) setDrafting(false);
                  });
              }}
            >
              <FilePenLine size={13} aria-hidden />
              {t("record.draftFromRecord")}
            </Button>
          )}
        </div>
      )}

      {playbooksOpen && onRunPrompt && (
        <div className="record-playbook-drawer">
          <div className="record-playbook-presets">
            {BUILTIN_PLAYBOOKS.map((pb) => (
              // raw-button: structured playbook preset card inside RecordPanel
              <button
                key={pb.id}
                type="button"
                className="record-playbook-card"
                onClick={() => {
                  setPlaybooksOpen(false);
                  onRunPrompt(buildPlaybookPrompt(pb, locale));
                }}
              >
                <span className="record-playbook-card-title">{t(pb.titleKey)}</span>
                <span className="record-playbook-card-desc">{t(pb.descKey)}</span>
              </button>
            ))}
          </div>
          <div className="record-playbook-custom">
            <TextArea
              className="record-playbook-textarea"
              rows={3}
              value={customChecklist}
              placeholder={t("playbooks.customPlaceholder")}
              aria-label={t("playbooks.customTitle")}
              onChange={(e) => setCustomChecklist(e.target.value)}
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={!customChecklist.trim()}
              onClick={runCustomPlaybook}
            >
              {t("playbooks.runCustom")}
            </Button>
          </div>
        </div>
      )}

      {hasControls && (
        <div className="record-controls">
          <Input
            type="search"
            size="sm"
            className="record-filter"
            value={filter}
            placeholder={t("record.filterPlaceholder")}
            aria-label={t("record.filterPlaceholder")}
            onChange={(e) => setFilter(e.target.value)}
          />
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
        </div>
      )}

      {total > 0 && (
        <div className="record-subbar">
          <div className="record-filter-chips" role="group" aria-label={t("record.filterByStatus")}>
            {(["all", "check", "risk", "confirmed"] as const).map((mode) => (
              // raw-button: compact status filter pill inside RecordPanel
              <button
                key={mode}
                type="button"
                className={`record-filter-chip${filterMode === mode ? " active" : ""}`}
                aria-pressed={filterMode === mode}
                onClick={() => setFilterMode(mode)}
              >
                {t(`record.filter.${mode}`)}
              </button>
            ))}
          </div>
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
                      label: t("toast.undoAction"),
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
            {activeList.length > 0 && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="record-mini-btn"
                  title={t("record.exportCsv")}
                  onClick={() => void exportStructured("csv")}
                >
                  <Download size={12} aria-hidden />
                  {t("record.csvShort")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="record-mini-btn"
                  title={t("record.exportJson")}
                  onClick={() => void exportStructured("json")}
                >
                  {t("record.jsonShort")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {total === 0 ? (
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
          {finding.group && <span className="record-matrix-group">{finding.group}</span>}
          <span className="record-matrix-field">{finding.key || t("record.noKey")}</span>
          {finding.verdict && (
            <span className={`record-verdict-badge record-verdict-${finding.verdict}`}>
              {t(`record.verdict.${finding.verdict}`)}
            </span>
          )}
        </td>
      )}
      <td className="record-matrix-val">
        {finding.value && <strong className="record-matrix-short">{finding.value}</strong>}
        <span className="record-matrix-claim">{finding.claim}</span>
      </td>
      <td className="record-matrix-page">
        {/* raw-button: compact page jump button inside the extraction matrix */}
        <button
          type="button"
          className={`record-matrix-jump record-matrix-level-${level}`}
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
  // Marks made against a different version of this file. Unlike the page index,
  // which is discarded when the file changes because it can be recomputed, the
  // reader's own marks are kept — the rectangles may now point at the wrong
  // place, but only the reader can judge that, and the snapshot still says what
  // was marked.
  const stale = marksAreStale(path, stamp);
  return (
    <section className="record-marks" aria-label={t("preview.marks")}>
      <h3 className="record-marks-title">{t("preview.marks")}</h3>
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
                className="record-mark-row"
                title={mark.note || mark.text || t("marks.noText")}
                onClick={() =>
                  onSelectMark ? onSelectMark(mark.page, mark.id) : onJumpToPage(mark.page)
                }
              >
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
                    label: t("toast.undoAction"),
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
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(finding.claim);
  const struck = Boolean(finding.struck);
  const byReader = finding.author === "reader";
  const trust: Trust = trustOf(finding, { stamp, totalPages, all, placement });
  const inactive = trust === "retracted";
  const superseded = all.some((f) => f.supersedes === finding.id);

  const submitEdit = () => {
    setFindingClaim(path, finding.id, draft, stamp || undefined);
    setEditing(false);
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
      <div className="record-entry-head">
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
        {(finding.group || finding.key) && (
          <span className="record-meta-tag">
            {[finding.group, finding.key].filter(Boolean).join(" · ")}
          </span>
        )}
        {finding.verdict && (
          <span className={`record-verdict-badge record-verdict-${finding.verdict}`}>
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
        {!inactive && !editing && (
          <Button
            variant="ghost"
            size="sm"
            icon
            className="record-edit"
            title={t("record.editClaim")}
            aria-label={t("record.editClaim")}
            onClick={() => {
              setDraft(finding.claim);
              setEditing(true);
            }}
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
              removeFinding(path, finding.id);
            }}
          >
            <Trash2 size={13} />
          </Button>
        )}
      </div>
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
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <div className="record-edit-actions">
            <Button type="submit" variant="secondary" size="sm" disabled={!draft.trim()}>
              {t("record.saveClaim")}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <p className="record-claim">{finding.claim}</p>
      )}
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
          onRevealFinding={onRevealFinding}
        />
      )}
      <div className="record-pages">
        {finding.pages.map((page) => (
          <Button
            key={page}
            variant="ghost"
            size="sm"
            className={`record-page-chip ${page === currentPage ? "here" : ""}`}
            title={t("preview.pageTitle", { page })}
            onClick={() => onJumpToPage(page)}
          >
            {page}
          </Button>
        ))}
        {finding.source && onRevealMessage && (hasMessage?.(finding.source.messageId) ?? true) && (
          <Button
            variant="ghost"
            size="sm"
            className="record-page-chip record-source-chip"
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
 * change it. Located: a button to the passage. Anything the reader can
 * settle: "I checked this". Confirmed: the way back out.
 */
function TrustLine({
  finding,
  trust,
  placement,
  path,
  stamp,
  onRevealFinding,
}: {
  finding: Finding;
  trust: Trust;
  placement: ReturnType<typeof useFindingPlacement>;
  path: string;
  stamp: string;
  onRevealFinding?: (id: string, page: number) => void;
}) {
  const { t, locale } = useI18n();
  if (trust === "located" && placement?.status === "located") {
    return (
      <Button
        variant="link"
        size="sm"
        className="record-locate record-locate-found"
        onClick={() => onRevealFinding?.(finding.id, placement.anchor.page)}
      >
        <Crosshair size={11} aria-hidden />
        {t(longKey("located"), { page: placement.anchor.page })}
      </Button>
    );
  }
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
  if (trust === "retracted") return null;
  // The level first, the reason after it — the same three words as the chips
  // in the answer, and the same sentence (16.0, one table of both).
  const level = recordLevel(trust);
  const doubtful = level === "check" || level === "notFound";
  // A mismatch names the numbers the claim states and the passage does not;
  // the reason is only given for a placement that has them (finding-trust.ts).
  const mismatch = placement?.status === "mismatch" ? placement : null;
  const text = t(longKey(trust), {
    page: mismatch?.anchor.page ?? finding.pages[0] ?? "",
    numbers: mismatch ? mismatch.unstated.join(locale === "zh-CN" ? "、" : ", ") : "",
  });
  return (
    <p className={`record-locate ${doubtful ? `record-locate-${level}` : "record-locate-unverified"}`}>
      {doubtful && <AlertTriangle size={11} aria-hidden />}
      {doubtful && <span className="record-level">{t(`level.${level}`)}</span>}
      {text}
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
