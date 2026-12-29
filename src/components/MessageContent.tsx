import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, ShieldCheck } from "lucide-react";
import { isAppNote, isCitationCheckMessage, isMissingCitationCheckMessage, withoutFixLines } from "../lib/run-citation-check";
import { extractCitations } from "../lib/citations";
import { splitQuote } from "../lib/quoted-draft";
import { QuoteChip } from "./QuoteChip";
import { readCitation } from "../lib/citation-check";
import { useCitationChecks } from "../hooks/useCitationChecks";
import { citationLevel } from "../lib/trust-level";
import { CitationContext } from "./CitationChip";
import type { UIMessage } from "ai";

/** Local runtime check matching AI SDK v7 `isToolUIPart` so rendering chat history never pulls the `ai-sdk` runtime chunk (30.0). */
function isToolUIPart(
  part: UIMessage["parts"][number],
): part is Extract<UIMessage["parts"][number], { state: string }> {
  return (
    part.type === "dynamic-tool" ||
    (typeof part.type === "string" && part.type.startsWith("tool-"))
  );
}
import { useI18n } from "../i18n";
import { collectReadPages } from "../lib/read-pages";
import { PageRefContext } from "./Markdown";
import { compressPageRanges } from "../lib/page-ranges";
import { getMarks, removeAssistantMarks, restoreMarks, subscribeMarks, type Mark } from "../lib/mark-store";
import { useOptionalToast } from "../hooks/useToast";
import {
  marksMade,
  segmentMessageParts,
  summarizeToolSteps,
  toolStepFromPart,
} from "../lib/tool-steps-summary";
import { answerAsShown } from "../lib/context-echo";
import { getPageWiseMetadata } from "../lib/message-metadata";
import { Markdown } from "./Markdown";
import { EmptyState } from "./EmptyState";

interface MessageContentProps {
  message: UIMessage;
  markdown?: boolean;
  /** True for the in-flight assistant reply — enables live tool progress UI. */
  live?: boolean;
  /** Brief transition after stream ends while history is compacted. */
  settling?: boolean;
  /** Inline status while tools run or before answer text arrives. */
  activity?: string | null;
  /**
   * A settled answer's footer carries its provenance (46.0): the steps it ran
   * and the pages it read sit in the footer's "…" menu, and the citation
   * stepper opens from the tally. Without a footer (no run metadata) they stay
   * here, under the answer.
   */
  provenanceInFooter?: boolean;
}

function partsSignature(parts: UIMessage["parts"] | undefined): string {
  if (!Array.isArray(parts)) return "0:";
  let sig = `${parts.length}:`;
  for (const p of parts) {
    if (p.type === "text" || p.type === "reasoning") {
      const mid = Math.floor(p.text.length / 2);
      sig += `${p.type[0]}${p.text.length}:${p.text.slice(0, 16)}:${p.text.slice(mid, mid + 16)}:${p.text.slice(-24)};`;
    } else if (isToolUIPart(p)) {
      const id = (p as { toolCallId?: string }).toolCallId ?? "";
      sig += `${p.type}:${p.state}:${id};`;
    } else sig += `${p.type};`;
  }
  return sig;
}

function messageParts(message: UIMessage): UIMessage["parts"] {
  if (Array.isArray(message.parts) && message.parts.length > 0) {
    return message.parts;
  }
  const legacy = (message as { content?: unknown }).content;
  if (typeof legacy === "string" && legacy.trim()) {
    return [{ type: "text", text: legacy }];
  }
  return [];
}

function hasAnswerText(parts: UIMessage["parts"]): boolean {
  return parts.some((p) => {
    if (p.type !== "text") return false;
    return !!answerAsShown(p.text ?? "").trim();
  });
}

function hasAnswerStream(parts: UIMessage["parts"], minChars = 8): boolean {
  return parts.some((p) => {
    if (p.type !== "text") return false;
    return (answerAsShown(p.text ?? "").trim().length ?? 0) >= minChars;
  });
}

/** "1.4s" — short enough to sit at the end of a line. */
function formatDuration(ms: number | undefined): string | null {
  if (ms == null || ms < 250) return null;
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
}

function ToolStepsBlock({
  parts,
  t,
  live = false,
  settling = false,
  durations = [],
}: {
  parts: Array<{ part: Parameters<typeof toolStepFromPart>[0]; index: number }>;
  t: (key: string, vars?: Record<string, string | number>) => string;
  live?: boolean;
  settling?: boolean;
  /** Per-step wall time, in the order the steps ran. */
  durations?: Array<number | undefined>;
}) {
  const onJump = useContext(PageRefContext);
  const steps = parts.map(({ part }) => toolStepFromPart(part, t));
  const { aggregate, summary, details, anyRunning } = summarizeToolSteps(steps, t);
  const totalMs = durations.reduce<number>((sum, ms) => sum + (ms ?? 0), 0);
  const totalLabel = formatDuration(totalMs);
  const anyFailed = steps.some((s) => s.failed);
  const useFold = aggregate || live;

  if (!useFold) {
    return (
      <span className="tool-chip">
        <span className="tool-chip-dot" aria-hidden>
          ·
        </span>
        {summary}
      </span>
    );
  }

  return (
    <div className={`tool-fold-wrap${settling ? " tool-fold-wrap--settling" : ""}${anyFailed ? " tool-fold-wrap--error" : ""}`}>
      <details className="tool-fold" open={live && anyRunning}>
        <summary className="tool-fold-summary">
          <span
            className={`tool-dot ${anyFailed ? "error" : anyRunning ? "running" : "done"}`}
            aria-hidden
          />
          <span className="tool-fold-label">{summary}</span>
          {/* Without this, "stuck" and "reading something large" look the same. */}
          {totalLabel && <span className="tool-step-duration">{totalLabel}</span>}
        </summary>
        <ol className="tool-steps-list">
          {details.map(({ label, count, page, failed }, detailIndex) => {
            const text = count > 1 ? t("agent.toolStepRepeat", { label, count }) : label;
            return (
              <li key={`${label}-${detailIndex}`} className={failed ? "tool-step-failed" : ""}>
                {/* A step that went to a page is a way back to that page. The
                    "pages read" trail below has always been clickable; this
                    list showed the same pages as dead text. */}
                {page !== undefined && onJump ? (
                  // raw-button: an inline affordance inside a step line — text with a target, not a control
                  <button
                    type="button"
                    className="text-action tool-step-link"
                    onClick={() => onJump(page)}
                    title={t("preview.pageTitle", { page })}
                  >
                    {text}
                  </button>
                ) : (
                  <span>{text}</span>
                )}
              </li>
            );
          })}
        </ol>
      </details>
    </div>
  );
}

function isRunningTool(part: UIMessage["parts"][number]): boolean {
  if (!isToolUIPart(part)) return false;
  const { state, preliminary } = part as { state?: string; preliminary?: boolean };
  // A preliminary output is progress from a tool still running (the outline's
  // `{ status: "building" }`), not its result.
  return (state !== "output-available" || preliminary === true) && state !== "output-error";
}

/**
 * Compact collapsible Verification Strip (42.0): lets readers step through every
 * citation in an answer (`1/N ← →`) and jump directly to each verified passage
 * on the PDF without pogo-sticking across the answer.
 */
/**
 * The strip's stops: every quoted citation with its reading, the same passage quoted for another
 * sentence too, since it may not hold there (54.0). `checks`
 * is what this reads, in the store (`readCitation` looks them up, with their
 * co-citations); it is an argument so the compiled strip re-reads when it moves.
 */
function stripItems(
  path: string,
  markdownText: string,
  citations: ReturnType<typeof extractCitations>,
  checks: readonly unknown[],
) {
  void checks;
  const out: Array<{
    pages: number[];
    quote: string;
    check: ReturnType<typeof readCitation>;
  }> = [];
  for (const c of citations) {
    if (!c.quote) continue;
    out.push({ pages: c.pages, quote: c.quote, check: readCitation(path, markdownText, c) });
  }
  return out;
}

type VerifyItem = ReturnType<typeof stripItems>[number];

/**
 * The answer's quoted citations as stops for the verification card, read
 * against the open document. Fewer than two is no list worth stepping through:
 * the one chip in the answer already jumps.
 */
export function useVerifyItems(markdownText: string): VerifyItem[] {
  const env = useContext(CitationContext);
  // Parsed once per answer; subscribed to by key (42.x): the strip re-reads
  // when one of *this answer's* checks lands, not on every check in the chat —
  // which made a long conversation O(answers × citations) per check.
  const citations = useMemo(() => (env && markdownText ? extractCitations(markdownText) : []), [env, markdownText]);
  const checks = useCitationChecks(env ? env.path : null, citations);
  const items = env ? stripItems(env.path, markdownText, citations, checks) : [];
  return items.length < 2 ? [] : items;
}

/** Reveal one stop on its page. */
function useJumpToItem() {
  const env = useContext(CitationContext);
  return (item: VerifyItem) => {
    if (!env) return;
    const p = item.check?.page ?? item.pages[0]!;
    env.onReveal(p, item.check?.rects ?? null, undefined, item.check?.secondPage);
  };
}

/**
 * The stepper itself: `1 / N · p.3`, the check's level, ← →, and the quote.
 * Opened from the answer's citation tally (46.0), or from the strip's own
 * toggle where there is no footer.
 */
export function VerificationCard({ items, index, onIndex }: { items: VerifyItem[]; index: number; onIndex: (i: number) => void }) {
  const { t } = useI18n();
  const jumpTo = useJumpToItem();
  const cardRef = useRef<HTMLDivElement>(null);
  const safeIdx = Math.min(index, items.length - 1);
  // Under the last answer it opened below the fold (54.0).
  useEffect(() => {
    cardRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [safeIdx]);
  if (items.length === 0) return null;
  const current = items[safeIdx]!;
  const status = current.check?.status ?? "pending";
  const level = citationLevel(status);
  const targetPage = current.check?.page ?? current.pages[0]!;

  const step = (delta: number) => {
    const nextIdx = (safeIdx + delta + items.length) % items.length;
    onIndex(nextIdx);
    jumpTo(items[nextIdx]!);
  };

  return (
    <div ref={cardRef} className="verify-strip-card" data-level={level}>
      <div className="verify-strip-nav">
        <span className="verify-strip-counter">
          {safeIdx + 1} / {items.length} · p.{targetPage}
        </span>
        {level !== "none" && (
          <span className={`tone-${level}`}>{t(`level.${level}`)}</span>
        )}
        <div className="verify-strip-arrows">
          {/* raw-button: compact stepper arrows inside the verification strip */}
          <button
            type="button"
            className="chip verify-strip-btn"
            aria-label={t("cite.verifyPrev")}
            onClick={() => step(-1)}
          >
            <ChevronLeft size={13} />
          </button>
          {/* raw-button: compact stepper arrows inside the verification strip */}
          <button
            type="button"
            className="chip verify-strip-btn"
            aria-label={t("cite.verifyNext")}
            onClick={() => step(1)}
          >
            <ChevronRight size={13} />
          </button>
        </div>
      </div>
      <blockquote className="verify-strip-quote">“{current.quote}”</blockquote>
    </div>
  );
}

/** Open the card on its first stop, revealing it on the page. */
export function useVerifyToggle(items: VerifyItem[]) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const jumpTo = useJumpToItem();
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && items.length > 0) jumpTo(items[Math.min(index, items.length - 1)]!);
  };
  return { open: open && items.length > 0, toggle, index, setIndex };
}

/** The strip where an answer has no footer to carry it (a transcript without run metadata). */
function VerificationStrip({ markdownText }: { markdownText: string }) {
  const { t } = useI18n();
  const items = useVerifyItems(markdownText);
  const verify = useVerifyToggle(items);
  if (items.length === 0) return null;

  return (
    <div className="verify-strip">
      {/* raw-button: compact inline toggle bar inside an answer */}
      <button type="button" className="chip verify-strip-toggle" aria-expanded={verify.open} onClick={verify.toggle}>
        <ShieldCheck size={12} aria-hidden />
        <span>{t("cite.verifyStrip", { count: items.length })}</span>
      </button>
      {verify.open && <VerificationCard items={items} index={verify.index} onIndex={verify.setIndex} />}
    </div>
  );
}

/** Clickable "pages read" trail: the pages the agent actually read this turn. */
function PagesReadTrail({ pages }: { pages: number[] }) {
  const { t } = useI18n();
  const onJump = useContext(PageRefContext);
  // One page is already named by the step that read it ("Read page 1") and,
  // usually, by the answer; a trail of one said it a third time (16.0).
  if (pages.length < 2) return null;
  const MAX = 12;
  const shown = pages.slice(0, MAX);
  const extra = pages.length - shown.length;
  return (
    <div className="pages-read-trail">
      <span className="pages-read-label">{t("agent.pagesRead")}</span>
      {shown.map((p) =>
        onJump ? (
          // raw-button: an inline page chip in a running trail; a control's padding would break the line
          <button
            key={p}
            type="button"
            className="chip pages-read-chip"
            onClick={() => onJump(p)}
            title={t("preview.pageTitle", { page: p })}
          >
            {p}
          </button>
        ) : (
          <span key={p} className="chip pages-read-chip">
            {p}
          </span>
        ),
      )}
      {extra > 0 && (
        <span className="pages-read-more">{t("agent.pagesReadMore", { count: extra })}</span>
      )}
    </div>
  );
}

/**
 * What this answer marked on the page, with the way back (56.0): the marks were made while the reader watched
 * the text, and only the "…" menu said so, as "used tools". Read from the marks there now, so the line goes
 * when they do, and after a restart Undo still takes away exactly these.
 */
function MarksMade({ ids }: { ids: readonly string[] }) {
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

function MessageContentInner({
  message,
  markdown = false,
  live = false,
  settling = false,
  activity = null,
  provenanceInFooter = false,
}: MessageContentProps) {
  const { t } = useI18n();
  const parts = messageParts(message);
  const footerOwnsProvenance =
    provenanceInFooter && !live && message.role === "assistant" && hasAnswerText(parts);
  const stepDurations = (getPageWiseMetadata(message)?.stepUsage ?? []).map((s) => s.durationMs);
  // Pages read by `read`, and pages whose text rode with the question (39.0).
  const readPages =
    message.role === "assistant" && !live
      ? [...new Set([...collectReadPages(parts), ...(getPageWiseMetadata(message)?.openingPages ?? [])])].sort((a, b) => a - b)
      : [];
  const segments = segmentMessageParts(parts);
  const marks = message.role === "assistant" && !live ? marksMade(parts) : [];
  // Which step each part belongs to: a part follows the step-start that opened its step. A tool
  // group's time is its own steps' time, not the whole run's (v33).
  const stepOfPart = stepIndexOfParts(parts);
  const stepsOf = (group: ReadonlyArray<{ index: number }>) => [...new Set(group.map(({ index }) => stepOfPart[index]!))];
  /*
   * Provenance under the answer, once there is an answer (17.0).
   *
   * While a run is going the steps belong at the top: they are the only thing
   * to look at until text arrives, and the live progress strip lives there
   * anyway. Once the answer is written they are provenance — "what it read" —
   * and a transcript that opens every turn with a tool line buries the answer
   * under its own receipts. Applied to settled messages only, so nothing moves
   * while text is still streaming in; the scroll container's `overflow-anchor`
   * holds the reader's place through the one reflow at the end of a run.
   *
   * Segment indices are carried through so React keys stay stable across the
   * reorder.
   */
  const indexed = segments.map((segment, index) => ({ segment, index }));
  const orderedSegments =
    live || !segments.some((s) => s.kind !== "tools")
      ? indexed
      : [
          ...indexed.filter(({ segment }) => segment.kind !== "tools"),
          ...indexed.filter(({ segment }) => segment.kind === "tools"),
        ];

  // What the walk below has seen: an answer body, and — while the run's
  // correction streams, its `〔…〕 → …` lines are not answer text, they are
  // placed on their sentences when it ends (39.0) — the check's message. One
  // local object rather than two reassigned `let`s, which the compiler cannot
  // follow into the `map` callback (42.x).
  const seen = { answerBody: false, afterCheck: false };
  const { citationFixesApplied: fixesApplied, citationRemoved: removed = 0, citationRewritten: rewritten } = getPageWiseMetadata(message) ?? {};

  const body = orderedSegments.map(({ segment, index: segmentIndex }) => {
    if (segment.kind === "tools") {
      if (footerOwnsProvenance) return null;
      return (
        <ToolStepsBlock
          key={`tools-${segmentIndex}`}
          parts={segment.parts}
          t={t}
          live={live}
          settling={settling}
          durations={stepsOf(segment.parts).map((step) => stepDurations[step])}
        />
      );
    }

    const { part, index } = segment;

    if (part.type === "text") {
      if (!part.text?.trim() && !live) return null;
      if (!part.text) return null;
      const stripped = message.role === "assistant" ? answerAsShown(part.text) : part.text;
      const displayText = live && seen.afterCheck ? withoutFixLines(stripped) : stripped;
      if (!displayText.trim() && !live) return null;
      seen.answerBody = true;
      if (markdown) {
        return (
          <Markdown key={index} live={live}>
            {displayText}
          </Markdown>
        );
      }
      // The passage a question is about stands over it, not in it (52.0).
      const { quote, rest } = splitQuote(displayText);
      return (
        <Fragment key={index}>
          {quote && <QuoteChip text={quote} />}
          {rest.trim() && <div className="message-body">{rest}</div>}
        </Fragment>
      );
    }

    if (part.type === "steering-message") {
      // What the reader said while the run worked, where the run took it (agent-steering.ts).
      const said = part.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ").trim();
      if (!said) return null;
      // The app's own check of the answer's quotes, not the reader's words (run-citation-check.ts).
      if (isAppNote(part.id) && !isCitationCheckMessage(part.id)) return null;
      if (isCitationCheckMessage(part.id)) {
        seen.afterCheck = true;
        const count = said.split("\n").filter((l) => l.startsWith("- ")).length;
        // A repair that placed nothing leaves no note once the run ends (v43.1): the chips and the
        // tally already mark those quotes, and a grey line under the answer read as part of it.
        if (!live && fixesApplied === 0 && !removed && !rewritten) return null;
        // An answer that quoted no pages was asked once to add quotes: that is not "N quotes did
        // not hold" (45.0: it read "0 quotes did not hold — corrected").
        if (isMissingCitationCheckMessage(part.id)) {
          if (!live && !fixesApplied && !rewritten) return null;
          return (
            <p key={index} className="message-check-note">
              <span>{t(live ? "agent.citationMissing" : "agent.citationAdded")}</span>
            </p>
          );
        }
        if (!live && count === 0) return null;
        // What was actually put right, once known: a partial repair says how much, not "corrected",
        // and a statement taken out is said to be that (56.0).
        const key = live
          ? "agent.citationCheck"
          : fixesApplied === undefined || fixesApplied + removed >= count
            ? "agent.citationCorrected"
            : "agent.citationCorrectedSome";
        const lines = [
          ...(live || fixesApplied !== 0 ? [t(key, { count: key === "agent.citationCorrected" ? (fixesApplied ?? count) : count, applied: fixesApplied ?? count })] : []),
          ...(!live && removed > 0 ? [t("agent.citationRemoved", { count: removed })] : []),
        ];
        if (lines.length === 0) return null;
        return (
          <p key={index} className="message-check-note">
            <span>{lines.join(t("agent.toolsSummarySep"))}</span>
          </p>
        );
      }
      const { quote, rest } = splitQuote(said);
      return (
        <Fragment key={index}>
          {quote && <QuoteChip text={quote} />}
          <p className="message-steer">
            <span className="message-steer-label">{t("agent.steerSaid")}</span> {rest}
          </p>
        </Fragment>
      );
    }

    if (part.type === "reasoning") {
      if (!part.text?.trim()) return null;
      return (
        <details key={index} className="reasoning-block" open={live || undefined}>
          <summary>{live ? t("agent.thinking") : t("agent.reasoningSummary")}</summary>
          <pre>{part.text}</pre>
        </details>
      );
    }

    return null;
  });

  // Said of a run that ended by itself: one that failed has its own message, one stopped needs none (54.0).
  const endedAs = getPageWiseMetadata(message)?.finishReason;
  const showEmptyReply =
    message.role === "assistant" && !seen.answerBody && !live && endedAs !== undefined && endedAs !== "error";

  return (
    <div className={`message-parts${settling ? " message-parts--settling" : ""}`}>
      {body}
      {/* The steps above show what is running; this line is only for the wait before any (v33). */}
      {live && activity && !hasAnswerStream(parts) && !parts.some(isRunningTool) && (
        <p className="agent-generating-line message-inline-progress" aria-live="polite">
          <span className="typing-dots" aria-hidden>
            <span />
            <span />
            <span />
          </span>
          {activity}
        </p>
      )}
      {showEmptyReply && (
        <EmptyState variant="inline" className="message-empty-reply">{t("agent.noReply")}</EmptyState>
      )}
      {!live && marks.length > 0 && <MarksMade ids={marks} />}
      {!live && !footerOwnsProvenance && seen.answerBody && message.role === "assistant" && (
        <VerificationStrip
          markdownText={parts
            .filter((p): p is { type: "text"; text: string } => p.type === "text")
            .map((p) => answerAsShown(p.text))
            .join("\n")}
        />
      )}
      {!footerOwnsProvenance && <PagesReadTrail pages={readPages} />}
    </div>
  );
}

/** Which step each part belongs to: a part follows the step-start that opened its step. */
function stepIndexOfParts(parts: ReadonlyArray<{ type: string }>): number[] {
  const out: number[] = [];
  let step = -1;
  parts.forEach((p, i) => {
    if (p.type === "step-start") step += 1;
    out[i] = Math.max(0, step);
  });
  return out;
}

/**
 * What a settled answer read and ran, for its footer's "…" menu (46.0): the
 * steps, folded as they were under the answer, and the pages read as chips that
 * jump. `null` when the run used no tool and read no pages.
 */
export function AnswerSources({ message }: { message: UIMessage }) {
  const { t } = useI18n();
  const parts = messageParts(message);
  const meta = getPageWiseMetadata(message);
  const readPages = answerReadPages(message);
  const toolParts = parts.flatMap((part, index) => (isToolUIPart(part) ? [{ part, index }] : []));
  if (toolParts.length === 0 && readPages.length === 0) return null;
  // The tools' own steps' time, as under the answer: not the step that wrote the answer (v33).
  const stepDurations = (meta?.stepUsage ?? []).map((s) => s.durationMs);
  const stepOfPart = stepIndexOfParts(parts);
  const durations = [...new Set(toolParts.map(({ index }) => stepOfPart[index]!))].map((step) => stepDurations[step]);
  return (
    <div className="answer-sources">
      {toolParts.length > 0 && (
        <ToolStepsBlock
          parts={toolParts as Parameters<typeof ToolStepsBlock>[0]["parts"]}
          t={t}
          durations={durations}
        />
      )}
      <PagesReadTrail pages={readPages} />
    </div>
  );
}

/** Pages read by `read`, and pages whose text rode with the question (39.0). */
export function answerReadPages(message: UIMessage): number[] {
  if (message.role !== "assistant") return [];
  const parts = messageParts(message);
  return [...new Set([...collectReadPages(parts), ...(getPageWiseMetadata(message)?.openingPages ?? [])])].sort(
    (a, b) => a - b,
  );
}

/** Whether `AnswerSources` has anything to show for this answer. */
export function hasAnswerSources(message: UIMessage): boolean {
  return messageParts(message).some(isToolUIPart) || answerReadPages(message).length > 0;
}

export const MessageContent = memo(
  MessageContentInner,
  (prev, next) => {
    if (prev.live !== next.live) return false;
    if (prev.settling !== next.settling) return false;
    if (prev.activity !== next.activity) return false;
    if (prev.provenanceInFooter !== next.provenanceInFooter) return false;
    if (prev.markdown !== next.markdown) return false;
    if (prev.message.id !== next.message.id) return false;
    if (prev.message.metadata !== next.message.metadata) return false;
    return partsSignature(prev.message.parts) === partsSignature(next.message.parts);
  },
);
