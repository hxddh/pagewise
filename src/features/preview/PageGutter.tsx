import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { useOptionalToast } from "../../hooks/useToast";
import type { AnswerNote, PageCitation } from "../../lib/page-citations";
import { cardLines, columnEntries, columnTops, cardExcerpt, dotPlaces, gutterEntries, type GutterEntry } from "./page-gutter";
import {
  getMarks,
  MAX_NOTE_TEXT,
  noteEditDone,
  setMarkColor,
  setMarkNote,
  type Mark,
  type MarkColor,
} from "../../lib/mark-store";

const COLOR_OPTIONS: readonly MarkColor[] = ["yellow", "red", "blue", "green"];
import { plainWords } from "../../lib/plain-formula";
import { findingHandle, getFindings } from "../../lib/finding-store";
import { placeFinding } from "../../lib/finding-anchors";
import { cachedCitationCheck, checkCitation } from "../../lib/citation-check";
import { onTakeTyped } from "../../lib/exit-flush";
import { setHoveredHighlight } from "../../lib/hover-highlight";
import { getPageGeometry, type PageGeometry } from "../../lib/pdf";
import { citationLabel } from "../../lib/remark-citations";
import { TRUST_TEXT, longText, stateKey, type TrustReason } from "../../lib/trust-text";
import { pdfRectToBox, topLeftRectToBox, type HighlightBox } from "./search-highlight";
import { AnchoredMenu } from "../../components/AnchoredMenu";
import { takeMarkOff } from "../../lib/mark-removal";
import { joinBrokenWords } from "../../lib/quoted-draft";
import { Copy, Trash2 } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { TextArea } from "../../components/ui/Field";

/**
 * Where a page sits, as the scroller laid it out.
 *
 * Handed over rather than recomputed: `page-layout.ts` decides where a page is
 * and `PageScroller` is the only thing that knows how the column centres it, so
 * the margin reads those numbers instead of inventing a second coordinate
 * system beside them.
 */
export interface PageMarginBox {
  /** Scrolltop of the page's top edge. */
  top: number;
  /** CSS length for the page's outer (right) edge within the column. */
  left: string;
  /** Rendered height of the page; the strip never runs past it. */
  height: number;
  /** The margin the column reserves: how wide the strip is. */
  width: number;
}

interface PageGutterProps {
  path: string;
  /** 1-based. */
  page: number;
  box: PageMarginBox;
  /** Bumped when this document's marks or findings change. */
  revision: number;
  /**
   * True while the panel is closed and the margin is the column (20.0): the
   * entries carry their words instead of being dots.
   */
  column: boolean;
  /** Answers citing each page, from the conversation — the dots' list. */
  citations?: Map<number, PageCitation[]> | null;
  /** Answers' sentences citing each page, with their states — the column's. */
  notes?: Map<number, AnswerNote[]> | null;
  /** For checking an answer's marker the panel has not mounted a chip for. */
  totalPages: number;
  /** Currently selected mark, to open its note popover beside its margin entry. */
  selectedMarkId?: string | null;
  /** The mark picked to write its note, by N or its menu (60.0). */
  writeNoteOf?: string | null;
  /** Open document stamp, to surface when a mark predates a modified file. */
  currentStamp?: string;
  /** Dismiss the active mark note popover. */
  onCloseMark?: () => void;
  /** The reader picked a mark: jump to it and open its note. */
  onSelectMark?: (page: number, id: string) => void;
  /** The reader picked a finding: show it on its page. */
  onSelectFinding?: (id: string, page: number) => void;
  /** The reader picked an answer: bring the turn in front of them. */
  onRevealMessage?: (messageId: string) => void;
  /**
   * Ask about an entry where it is (v34): the words to start the question with —
   * a finding's handle and page, so the assistant can correct it with
   * `record (replaces)`; a mark's page and words — go to wherever the reader asks
   * (the margin's ask bar or the composer), not sent.
   */
  onFollowUp?: (seed: string) => void;
}

/** A mark's or finding's words, short enough to quote back in a question. */
function seedExcerpt(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 120 ? `${clean.slice(0, 119).trimEnd()}…` : clean;
}

/** The line of the page an entry is about: the first of its passage. */
async function anchorFor(
  path: string,
  page: number,
  entry: GutterEntry,
  geometry: PageGeometry,
  totalPages: number,
): Promise<HighlightBox | undefined> {
  if (entry.kind === "mark") {
    const mark = getMarks(path).find((m) => m.id === entry.id);
    const rect = mark?.rects[0];
    return rect ? topLeftRectToBox(rect, geometry) : undefined;
  }
  if (entry.kind === "finding") {
    const finding = getFindings(path).find((f) => f.id === entry.id);
    if (!finding) return undefined;
    const placement = await placeFinding(path, finding);
    if (placement.status !== "located" && placement.status !== "mismatch") return undefined;
    const { anchor } = placement;
    const rect = anchor.page === page ? (anchor.rects?.[0] ?? anchor.bounds) : anchor.secondPage?.page === page ? anchor.secondPage.rects[0] : undefined;
    return rect && pdfRectToBox(rect, geometry);
  }
  for (const citation of entry.citations ?? []) {
    if (!citation.pages.includes(page)) continue;
    const check = cachedCitationCheck(path, citation) ?? (await checkCitation(path, totalPages, citation));
    if (check.status === "located" && check.page === page && check.rects?.length) {
      return pdfRectToBox(check.rects[0]!, geometry);
    }
  }
  return undefined;
}

/** One entry, whatever is added before it. An answer has a card for each of its sentences. */
const keyOf = (entry: GutterEntry) => `${entry.kind}-${entry.id}${entry.kind === "answer" ? `-${entry.text}` : ""}`;

/** Whose ink an entry is drawn in: the reader's, or the assistant's. */
const inkOf = (entry: GutterEntry) => (entry.kind === "mark" && !entry.assistant ? "mark" : "finding");

/** The strip's entries as of the marks/findings `revision` (not read: a dependency for the compiler). */
function entriesAsOf(
  column: boolean,
  path: string,
  page: number,
  citations: Parameters<typeof gutterEntries>[2],
  notes: Map<number, AnswerNote[]> | null | undefined,
  revision: number,
): GutterEntry[] {
  void revision;
  return column ? columnEntries(path, page, notes) : gutterEntries(path, page, citations);
}

/** The selected mark if it is on this page, as of `revision` (see `entriesAsOf`). */
function selectedMarkAsOf(
  path: string,
  page: number,
  selectedMarkId: string | null | undefined,
  revision: number,
): Mark | null {
  void revision;
  if (!selectedMarkId) return null;
  const found = getMarks(path).find((m) => m.id === selectedMarkId);
  return found && found.page === page ? found : null;
}

/** Typing has stopped: its words are saved. */
const NOTE_SAVE_MS = 1_000;
/** A note this near its limit had the end of a paste left out, or will: a browser does not cut an emoji in two. */
const NOTE_FULL = MAX_NOTE_TEXT - 16;
/** And at the latest this long after the first of them: who types without a pause is saved too (58.0). */
const NOTE_SAVE_AT_LATEST_MS = 3_000;

function MarkNotePopoverBody({
  path,
  mark,
  currentStamp,
  write,
  onClose,
  onFollowUp,
}: {
  path: string;
  mark: Mark;
  /** Opened to write its note: the box is there and has the keys. */
  write: boolean;
  currentStamp: string;
  onClose: () => void;
  onFollowUp?: (seed: string) => void;
}) {
  const { t } = useI18n();
  const toast = useOptionalToast();
  const [note, setNote] = useState(mark.note);
  /** The note's box is open: there is a note, or the reader wants one. */
  const barRef = useRef<HTMLDivElement>(null);
  const [writing, setWriting] = useState(write || Boolean(mark.note));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // What the note says now, for the save on close. Copied after commit, not
  // during render (42.x: the compiler refuses a render-time ref write).
  const latest = useRef(note);
  useLayoutEffect(() => {
    latest.current = note;
  });

  // As tall as what is written in it, to the stylesheet's limit (59.0): five lines of a note showed three.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [note, writing]);

  /** The note as the store has it, as far as this card knows. */
  const kept = useRef(mark.note);
  const timer = useRef<number | undefined>(undefined);
  const composing = useRef(false);
  /** When the first word not saved yet was typed. */
  const unsavedSince = useRef<number | null>(null);
  const save = useCallback(() => {
    window.clearTimeout(timer.current);
    unsavedSince.current = null;
    kept.current = latest.current;
    setMarkNote(path, mark.id, latest.current);
  }, [path, mark.id]);
  // Its words were saved only when the card was left: closing the window lost them (56.0).
  const saveSoon = () => {
    window.clearTimeout(timer.current);
    unsavedSince.current ??= Date.now();
    const latestIn = unsavedSince.current + NOTE_SAVE_AT_LATEST_MS - Date.now();
    if (!composing.current) timer.current = window.setTimeout(save, Math.max(0, Math.min(NOTE_SAVE_MS, latestIn)));
  };

  // Changed elsewhere, by Undo: shown, unless there is more typed here since.
  useEffect(() => {
    if (mark.note === kept.current) return;
    const untouched = latest.current === kept.current;
    kept.current = mark.note;
    if (untouched) setNote(mark.note);
  }, [mark.note]);

  useEffect(() => {
    const stop = onTakeTyped(save);
    return () => {
      stop();
      save();
      noteEditDone(path);
    };
  }, [save, path]);

  const remove = () => {
    save();
    takeMarkOff(path, { ...mark, note: kept.current }, t, toast?.showToast);
    onClose();
  };

  const startNote = () => {
    setWriting(true);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };
  useEffect(() => {
    // Picked to be acted on: its row has the keys, or Delete fell into the words of its note.
    requestAnimationFrame(() => (write ? textareaRef.current : barRef.current?.querySelector("button"))?.focus());
  }, [write]);
  // The mark is what is picked: the keys that act on it do, wherever in its bar the focus is.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target === textareaRef.current || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key !== "Delete" && e.key !== "Backspace" && e.key.toLowerCase() !== "n") return;
    e.preventDefault();
    if (e.key.toLowerCase() === "n") startNote();
    else remove();
  };

  return (
    <div onKeyDown={onKeyDown}>
      {currentStamp && mark.stamp && mark.stamp !== currentStamp && <p className="mark-stale-note">{t("marks.staleMark")}</p>}
      {writing && (
        <>
        <TextArea
          ref={textareaRef}
          className="gutter-mark-input"
          value={note}
          maxLength={MAX_NOTE_TEXT}
          placeholder={t("marks.notePlaceholder")}
          onChange={(e) => {
            setNote(e.target.value);
            saveSoon();
          }}
          // Half a word being composed waits for the rest of it.
          onCompositionStart={() => {
            composing.current = true;
            window.clearTimeout(timer.current);
          }}
          onCompositionEnd={() => {
            composing.current = false;
            saveSoon();
          }}
          onBlur={() => {
            save();
            noteEditDone(path);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              save();
              onClose();
            }
          }}
        />
          {note.length > NOTE_FULL && <p className="mark-stale-note" role="status">{t("marks.noteFull", { n: MAX_NOTE_TEXT })}</p>}
        </>
      )}
      <div className="mark-bar" ref={barRef}>
        <div className="gutter-mark-colors" role="radiogroup" aria-label={t("marks.colorLabel")}>
          {COLOR_OPTIONS.map((color) => {
            const active = (mark.color ?? "yellow") === color;
            const label = t(`marks.color.${color}`);
            return (
              // raw-button: a compact 16px circular swatch inside the mark note popover
              <button
                key={color}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={label}
                title={label}
                className={`gutter-color-dot gutter-color-${color}${active ? " active" : ""}`}
                onClick={() => setMarkColor?.(path, mark.id, color)}
              />
            );
          })}
        </div>
        <Button
          variant="ghost"
          size="md"
          aria-pressed={writing}
          onClick={startNote}
        >
          {t("marks.note")}
        </Button>
        {onFollowUp && (
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              save();
              onClose();
              onFollowUp(t("gutter.followUpMark", { page: mark.page, text: seedExcerpt(mark.text || mark.note) }));
            }}
          >
            {t("agent.ask")}
          </Button>
        )}
        {mark.text && (
          <Button variant="ghost" size="md" icon title={t("agent.copy")} aria-label={t("agent.copy")} onClick={() => void navigator.clipboard.writeText(joinBrokenWords(mark.text)).catch(() => toast?.showToast(t("toast.copyFailed"), "error"))}>
            <Copy size={15} aria-hidden />
          </Button>
        )}
        <Button variant="ghost" size="md" icon title={t("marks.delete")} aria-label={t("marks.delete")} onClick={remove}>
          <Trash2 size={15} aria-hidden />
        </Button>
      </div>
    </div>
  );
}

export const PageGutter = memo(function PageGutter({
  path,
  page,
  box,
  revision,
  column,
  citations,
  notes,
  totalPages,
  selectedMarkId = null,
  writeNoteOf = null,
  currentStamp = "",
  onCloseMark,
  onSelectMark,
  onSelectFinding,
  onRevealMessage,
  onFollowUp,
}: PageGutterProps) {
  const { t, locale } = useI18n();
  const gutterRef = useRef<HTMLDivElement>(null);
  const entryRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const activeAnchorRef = useRef<HTMLElement | null>(null);
  const [expandedAnswerIdx, setExpandedAnswerIdx] = useState<number | null>(null);
  const answerAnchorRef = useRef<HTMLElement | null>(null);
  // A finding's card in the column (v34): its claim, its words, and the way to ask about it.
  const [expandedFindingId, setExpandedFindingId] = useState<string | null>(null);
  const findingAnchorRef = useRef<HTMLElement | null>(null);
  const litByMeRef = useRef(false);

  useEffect(
    () => () => {
      if (litByMeRef.current) {
        litByMeRef.current = false;
        setHoveredHighlight(null);
      }
    },
    [],
  );

  // `revision` is the marks/findings subscription: both read stores that are
  // not React state, so it is an argument and the memo re-reads when it moves
  // (42.x — as a dependency the body never read, it was an "extra dependency"
  // that kept the compiler off this component). Still memoized by hand: the
  // placement effect below is keyed on `entries`, and a fresh array per render
  // would loop it wherever the compiler does not run (the test suite).
  const entries = useMemo(
    () => entriesAsOf(column, path, page, citations, notes, revision),
    [column, path, page, citations, notes, revision],
  );
  const selectedMark = useMemo(
    () => selectedMarkAsOf(path, page, selectedMarkId, revision),
    [path, page, selectedMarkId, revision],
  );

  useEffect(() => {
    setExpandedAnswerIdx(null);
    setExpandedFindingId(null);
  }, [column, path, page]);

  /** Where on the page each entry's line is; one not looked up yet is not in it. */
  const [anchors, setAnchors] = useState<ReadonlyMap<string, HighlightBox | undefined>>(new Map());
  /** Of a place several share: the one the next click opens. */
  const [turn, setTurn] = useState<{ key: string; i: number } | null>(null);
  useEffect(() => {
    if (entries.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const geometry = await getPageGeometry(path, page);
        const found = new Map<string, HighlightBox | undefined>();
        for (const entry of entries) {
          found.set(keyOf(entry), await anchorFor(path, page, entry, geometry, totalPages));
          if (cancelled) return;
        }
        if (!cancelled) setAnchors(found);
      } catch {
        if (!cancelled) setAnchors(new Map(entries.map((entry) => [keyOf(entry), undefined])));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, page, totalPages, entries]);

  // The open mark's popover hangs off its entry, else its mark on the page,
  // else the strip. Resolved after commit — the entry's button is attached by
  // then — and before Radix's anchor (a passive effect) reads it.
  useLayoutEffect(() => {
    if (!selectedMark) return;
    const pageMarkEl = document.querySelector<HTMLElement>(
      `.pdf-page-slot[data-page="${page}"] .pdf-mark[data-mark-id="${CSS.escape(selectedMark.id)}"]`,
    );
    activeAnchorRef.current =
      entryRefs.current.get(`mark-${selectedMark.id}`) ?? pageMarkEl ?? gutterRef.current;
  });

  // The words the open note is about: its card does not lie over them (56.0).
  const selectedId = selectedMark?.id;
  const markedWords = useCallback(
    () =>
      selectedId
        ? [...document.querySelectorAll(`.pdf-page-slot[data-page="${page}"] .pdf-mark-selected`)].map((e) => e.getBoundingClientRect())
        : [],
    [page, selectedId],
  );

  if (entries.length === 0 && !selectedMark) return null;

  const clearHovered = () => {
    litByMeRef.current = false;
    setHoveredHighlight(null);
  };

  const hoverEntry = (entry: GutterEntry) => {
    if (entry.kind === "mark") {
      litByMeRef.current = true;
      setHoveredHighlight({ kind: "mark", path, id: entry.id });
      return;
    }
    if (entry.kind === "finding") {
      litByMeRef.current = true;
      setHoveredHighlight({ kind: "finding", path, id: entry.id });
      return;
    }
    for (const c of entry.citations ?? []) {
      const check = cachedCitationCheck(path, c);
      if (check?.rects?.length && check.page) {
        litByMeRef.current = true;
        setHoveredHighlight({
          kind: "citation",
          path,
          page: check.page,
          rects: check.rects,
          secondPage: check.secondPage,
        });
        return;
      }
    }
  };

  const expandedEntry =
    expandedAnswerIdx !== null && entries[expandedAnswerIdx]?.kind === "answer"
      ? entries[expandedAnswerIdx]!
      : null;

  const note = (entry: GutterEntry): string => {
    switch (entry.kind) {
      case "mark":
        return entry.note;
      case "finding":
        return entry.note;
      case "answer":
        return entry.note || t("gutter.answerCites", { page: entry.page });
    }
  };

  const label = (entry: GutterEntry): string => {
    switch (entry.kind) {
      case "mark":
        return entry.fromNote
          ? t("marks.markWithNote", { note: entry.note })
          : t("marks.markPlain", { text: entry.note.slice(0, 80) });
      case "finding":
        return t("record.onPage", { claim: entry.note });
      case "answer":
        return t("gutter.answerCites", { page: entry.page });
    }
  };

  const activate = (entry: GutterEntry, index: number, targetEl: HTMLButtonElement) => {
    if (entry.kind === "mark") {
      if (selectedMarkId === entry.id) onCloseMark?.();
      else onSelectMark?.(entry.page, entry.id);
      return;
    }
    if (entry.kind === "finding") {
      onSelectFinding?.(entry.id, entry.page);
      if (column && onFollowUp) {
        findingAnchorRef.current = targetEl;
        setExpandedFindingId((prev) => (prev === entry.id ? null : entry.id));
      }
      return;
    }
    if (column) {
      answerAnchorRef.current = targetEl;
      setExpandedAnswerIdx((prev) => (prev === index ? null : index));
      return;
    }
    onRevealMessage?.(entry.id);
  };

  /** A mark whose words this version of the file does not surely have (55.0). */
  const lost = (entry: GutterEntry) => Boolean(currentStamp && entry.stamp && entry.stamp !== currentStamp);

  const bindEntryRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) entryRefs.current.set(key, el);
    else entryRefs.current.delete(key);
  };

  const markPopover = selectedMark ? (
    <AnchoredMenu
      open={true}
      onClose={() => onCloseMark?.()}
      anchorRef={activeAnchorRef}
      className="anchored-popover mark-card"
      align="end"
      role="dialog"
      keepClear={markedWords}
      over
    >
      <MarkNotePopoverBody
        // A card for each mark: what is typed for one is never another's.
        key={`${path}\n${selectedMark.id}`}
        path={path}
        mark={selectedMark}
        currentStamp={currentStamp}
        write={writeNoteOf === selectedMark.id}
        onClose={() => onCloseMark?.()}
        onFollowUp={onFollowUp}
      />
    </AnchoredMenu>
  ) : null;

  if (!column) {
    // Not before its line is known: it would arrive at the page's top and jump.
    const drawn = entries.filter((entry) => anchors.has(keyOf(entry)));
    const middle = (line: HighlightBox | undefined) => line && line.top + line.height / 2;
    return (
      <div
        ref={gutterRef}
        className="page-gutter"
        role="group"
        aria-label={t("gutter.label")}
        data-page={page}
        style={{ top: box.top, left: box.left, height: box.height }}
      >
        {dotPlaces(drawn.map((entry) => middle(anchors.get(keyOf(entry)))), box.height).map(({ at, of }) => {
          const here = of.map((i) => drawn[i]!);
          const key = keyOf(here[0]!);
          const next = here[turn?.key === key ? turn.i % here.length : 0]!;
          return (
            // raw-button: a dot in the page margin — it has no box the shared
            // button styles could give it, and the group above is its label.
            <button
              key={key}
              ref={(el) => here.forEach((entry) => bindEntryRef(`${entry.kind}-${entry.id}`)(el))}
              type="button"
              className="gutter-dot"
              data-gutter-kind={here.map((entry) => entry.kind).join(" ")}
              style={{ top: at }}
              title={here.map(note).join("\n")}
              aria-label={here.map(label).join("\n")}
              onMouseEnter={() => hoverEntry(next)}
              onMouseLeave={clearHovered}
              onClick={(e) => {
                activate(next, 0, e.currentTarget);
                setTurn({ key, i: here.indexOf(next) + 1 });
              }}
            >
              {(["mark", "finding"] as const).map((ink) => {
                const inked = here.filter((entry) => inkOf(entry) === ink);
                return inked.length > 0 && <span key={ink} className={`gutter-dot-${ink}${inked.every(lost) ? " gutter-unplaced" : ""}`} />;
              })}
            </button>
          );
        })}
        {markPopover}
      </div>
    );
  }

  const expandedFinding = expandedFindingId ? getFindings(path).find((f) => f.id === expandedFindingId) ?? null : null;
  const expandedReason = expandedEntry?.reason as TrustReason | undefined;
  const leadLevel = expandedReason ? TRUST_TEXT[expandedReason].level : "verified";
  const doubted = leadLevel === "verified" ? null : leadLevel;
  const expandedPages = (expandedEntry?.citations ?? [])
    .map((c) => citationLabel(c.pages))
    .join(", ");
  const expandedVerdict = expandedReason
    ? longText(t, locale, expandedReason, expandedEntry?.unstated, {
        page: String(expandedEntry!.page),
        pages: expandedPages || String(expandedEntry!.page),
      })
    : null;
  const expandedQuote = expandedEntry?.citations?.find((c) => c.quote)?.quote ?? null;

  const tops = columnTops(entries.map((entry) => anchors.get(keyOf(entry))?.top), box.height);
  const lines = cardLines(entries.length, box.height);

  return (
    <div
      ref={gutterRef}
      className="page-gutter page-gutter-column"
      role="group"
      aria-label={t("gutter.label")}
      data-page={page}
      style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
    >
      {entries.map((entry, i) => {
        const reason = entry.reason as TrustReason | undefined;
        const level = reason ? TRUST_TEXT[reason].level : "none";
        const pages = (entry.citations ?? [])
          .map((c) => citationLabel(c.pages))
          .join(", ");
        const title = reason
          ? `${entry.text}\n${longText(t, locale, reason, entry.unstated, {
              page: String(entry.page),
              pages: pages || String(entry.page),
            })}`
          : note(entry);
        const top = tops[i] ?? 0;
        const ink = `gutter-note-${entry.kind === "mark" ? inkOf(entry) : entry.kind}${reason ? ` gutter-note-${level}` : ""}`;
        return (
          <Fragment key={`${entry.kind}-${entry.id}-${i}`}>
            {/* raw-button: a card in the page margin, not a control with a box
                of its own — the strip is its frame and the group above is its
                label. */}
            <button
              ref={bindEntryRef(`${entry.kind}-${entry.id}`)}
              type="button"
              className={`gutter-note ${ink}${lost(entry) ? " gutter-unplaced" : ""}`}
              data-gutter-kind={entry.kind}
              data-gutter-id={entry.id}
              data-gutter-state={entry.state}
              aria-expanded={
                entry.kind === "answer"
                  ? expandedAnswerIdx === i
                  : entry.kind === "finding" && onFollowUp
                    ? expandedFindingId === entry.id
                    : undefined
              }
              style={{ top: `${top * 100}%` }}
              title={title}
              aria-label={entry.kind === "answer" ? title : label(entry)}
              onMouseEnter={() => hoverEntry(entry)}
              onMouseLeave={clearHovered}
              onClick={(e) => activate(entry, i, e.currentTarget)}
            >
              <span className="gutter-note-text" style={lines < 3 ? { WebkitLineClamp: lines } : undefined}>{cardExcerpt(entry.clause || entry.text)}</span>
              {entry.state && (
                <span className="gutter-note-state">{t(stateKey(entry.state, reason))}</span>
              )}
            </button>
          </Fragment>
        );
      })}
      {markPopover}
      {expandedFinding && onFollowUp && (
        <AnchoredMenu
          open={true}
          onClose={() => setExpandedFindingId(null)}
          anchorRef={findingAnchorRef}
          className="anchored-popover cite-popover"
          align="end"
          role="dialog"
        >
          <div className="cite-popover-body" aria-label={t("gutter.label")}>
            <p className="gutter-popover-lead">{plainWords(expandedFinding.claim)}</p>
            {expandedFinding.evidence && (
              <blockquote className="cite-popover-quote">“{expandedFinding.evidence}”</blockquote>
            )}
          </div>
          <div className="cite-popover-actions">
            <ListRow
              label={t("gutter.followUp")}
              onClick={() => {
                const f = expandedFinding;
                setExpandedFindingId(null);
                onFollowUp(
                  t("gutter.followUpFinding", {
                    handle: findingHandle(f.id),
                    page: f.pages.includes(page) ? page : f.pages[0] ?? page,
                    claim: seedExcerpt(f.claim),
                  }),
                );
              }}
            />
          </div>
        </AnchoredMenu>
      )}
      {expandedEntry && (
        <AnchoredMenu
          open={true}
          onClose={() => setExpandedAnswerIdx(null)}
          anchorRef={answerAnchorRef}
          className="anchored-popover cite-popover"
          align="end"
          role="dialog"
        >
          <div className="cite-popover-body" aria-label={t("gutter.label")}>
            <p
              // The reader's own sentence: coloured only where there is something to look at.
              className={`gutter-popover-lead ${doubted ? `tone-${doubted}` : ""}`}
            >
              {expandedEntry.text}
            </p>
            {expandedVerdict && <p className="cite-popover-review">{expandedVerdict}</p>}
            {expandedQuote && (
              <blockquote
                className="cite-popover-quote"
              >
                “{expandedQuote}”
              </blockquote>
            )}
          </div>
          {onRevealMessage && (
            <div className="cite-popover-actions">
              <ListRow
                label={t("gutter.openInChat")}
                onClick={() => {
                  const msgId = expandedEntry.id;
                  setExpandedAnswerIdx(null);
                  onRevealMessage(msgId);
                }}
              />
            </div>
          )}
        </AnchoredMenu>
      )}
    </div>
  );
});
