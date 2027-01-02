import { Fragment, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { UIMessage } from "ai";
import { useOptionalToast } from "../hooks/useToast";
import { useI18n } from "../i18n";
import { ATTENTION_STATES, sentenceStates, sentenceTally, type SentenceState, type SentenceTally } from "../lib/answer-sentences";
import { checkAnswer, checksEpoch, subscribeChecks } from "../lib/citation-check";
import { getMarks, removeAssistantMarks, restoreMarks, subscribeMarks, type Mark } from "../lib/mark-store";
import type { PageWiseMessageMetadata } from "../lib/message-metadata";
import { compressPageRanges } from "../lib/page-ranges";
import { readingsRevision } from "../lib/second-reading-store";
import { marksMade } from "../lib/tool-steps-summary";
import { AnswerUsage } from "./AnswerUsage";
import { CitationChip, CitationContext, type CitationEnv } from "./CitationChip";

type Sentences = ReturnType<typeof sentenceStates> | null;

interface AnswerNotesProps {
  sentences: Sentences;
  metadata: PageWiseMessageMetadata | undefined;
  /** Asks again, for an answer that did not reach its end. */
  onRetry?: (readAll?: boolean) => void;
}

/** What changes how a finished answer is read, said under it: in the panel's row and in the margin alike (58.0). */
export function AnswerNotes({ metadata, sentences, onRetry }: AnswerNotesProps) {
  const { t } = useI18n();
  return (
    <>
      {/* No chip says which one it is: the sentence is named. */}
      {sentences?.filter((r) => r.state === "check" && r.sentence.citations.length === 0).map((r) => (
        <span key={r.sentence.start} className="message-usage message-usage-note">
          {t("agent.uncitedOff", { text: r.sentence.text })}
        </span>
      ))}
      {metadata?.closest && (
        <span className="message-usage message-usage-note">
          {t("agent.closest")} <CitationChip link={{ pages: [metadata.closest.page], quote: metadata.closest.quote }}>{metadata.closest.page}</CitationChip>
        </span>
      )}
      <AnswerUsage metadata={metadata} only="notes" onRetry={onRetry} />
    </>
  );
}

/**
 * What this answer marked on the page, with the way back (56.0): the marks were made while the reader watched
 * the text, and only the "…" menu said so, as "used tools". Read from the marks there now, so the line goes
 * when they do, and after a restart Undo still takes away exactly these.
 */
export function MarksMade({ ids }: { ids: readonly string[] }) {
  const { t } = useI18n();
  const toast = useOptionalToast();
  const path = useContext(CitationContext)?.path ?? null;
  const mine = (mark: Mark) => ids.includes(mark.id);
  const pages = useSyncExternalStore(subscribeMarks, () =>
    path ? compressPageRanges([...new Set(getMarks(path).filter(mine).map((m) => m.page))]) : "",
  );
  if (!path || !pages) return null;
  return (
    <p className="message-check-note">
      <span>{t("agent.activityMark", { page: pages })}</span>
      {" · "}
      {/* raw-button: the end of a line of text, not a control of its own */}
      <button
        type="button"
        className="text-action"
        onClick={() => {
          const removed = removeAssistantMarks(path, mine);
          if (removed.length === 0) return;
          toast?.showToast(t("marks.assistantCleared", { count: removed.length }), "default", {
            label: t("nativeMenu.undo"),
            onClick: () => restoreMarks(path, removed),
          });
        }}
      >
        {t("nativeMenu.undo")}
      </button>
    </p>
  );
}

/** An answer's sentences and what their checks found, where nothing else has read them; `null` without a text. */
export function useAnswerSentences(env: CitationEnv, text: string) {
  const { path, totalPages } = env;
  const epoch = useSyncExternalStore(subscribeChecks, checksEpoch);
  const readings = useSyncExternalStore(subscribeChecks, readingsRevision);
  const [checked, setChecked] = useState<unknown>(null);
  useEffect(() => {
    let alive = true;
    if (text) void checkAnswer(path, totalPages, text).then((tally) => alive && setChecked(tally), () => {});
    return () => {
      alive = false;
    };
  }, [path, totalPages, text, epoch]);
  const asOf = useMemo(() => ({ checked, readings }), [checked, readings]);
  return useMemo(() => (text ? sentenceStates(path, text, asOf) : null), [path, text, asOf]);
}

/** How many sentences ask for the reader's eyes, in the row under the margin's answer; pressed, it goes to the first of them (59.0). */
export function AnswerConcerns({ sentences }: { sentences: Sentences }) {
  const counts = sentences && sentenceTally(sentences);
  const states = ATTENTION_STATES.filter((state) => counts?.[state]);
  if (!counts || states.length === 0) return null;
  return (
    // raw-button: a line of text that goes to the sentence it counts
    <button
      type="button"
      className="margin-concerns"
      onClick={(e) => {
        const card = e.currentTarget.closest(".margin-reply-card");
        // One with no mark of its own is named under the answer.
        const first = card?.querySelector<HTMLElement>(".cite-level-check, .cite-level-notFound") ?? card?.querySelector<HTMLElement>(".margin-notes");
        first?.scrollIntoView({ block: "center" });
        first?.focus({ preventScroll: true });
      }}
    >
      <TallyWords counts={counts} states={states} />
    </button>
  );
}

/** "1 to check · 1 not found", each in its colour. */
export function TallyWords({ counts, states }: { counts: SentenceTally; states: readonly SentenceState[] }) {
  const { t } = useI18n();
  return states.map((state, i) => (
    <Fragment key={state}>
      {i > 0 && " · "}
      <span className={`tone-${state}`}>{t(`cite.tallyLevel.${state}`, { count: String(counts[state]) })}</span>
    </Fragment>
  ));
}

export function MarginNotes({ parts, ...rest }: AnswerNotesProps & { parts?: UIMessage["parts"] }) {
  const marks = marksMade(parts ?? []);
  return (
    <div className="margin-notes">
      {marks.length > 0 && <MarksMade ids={marks} />}
      <AnswerNotes {...rest} />
    </div>
  );
}
