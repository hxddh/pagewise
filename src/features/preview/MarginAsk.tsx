import { AnswerConcerns, MarginNotes, useAnswerSentences } from "../../components/AnswerNotes";
import type { PageWiseMessageMetadata } from "../../lib/message-metadata";
import { observeSettled } from "../../lib/pane-slide";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { UIMessage } from "ai";
import { ArrowUp, MessageCircle, X } from "lucide-react";
import { keepAnswer, keepPagesFor } from "../../lib/keep-answer";
import { keptFromMessage, subscribeFindings } from "../../lib/finding-store";
import { useI18n } from "../../i18n";
import { besidePage, pagesInView, type BesidePage } from "./beside-page";
import { isImeComposing } from "../../lib/ime";
import { Markdown, PageRefContext } from "../../components/Markdown";
import { Button } from "../../components/ui/Button";
import { ListRow } from "../../components/ui/ListRow";
import { TextArea } from "../../components/ui/Field";
import { QuoteChip } from "../../components/QuoteChip";
import { shownWords } from "../../lib/asked-task";
import { splitQuote, withQuote } from "../../lib/quoted-draft";
import { subscribeWaitingSteer, waitingSteer } from "../../lib/agent-steering";
import { requestOpenDocSearch } from "../../lib/events";
import { CitationContext, type CitationEnv } from "../../components/CitationChip";
import { isAppNote } from "../../lib/citation-fixes";
import { focusReader } from "../../lib/preview-actions";

/** The Living Margin's ask bar when the chat column is closed, and the answer it got. */
export interface MarginAskState {
  draft: string;
  busy: boolean;
  progress?: string | null;
  errorMessage?: string | null;
  onDismissError?: () => void;
  /** The question the error is about, and asking it again. */
  failedQuestion?: string | null;
  onRetry?: (readAll?: boolean) => void;
  /** The latest answer, as the model wrote it (markdown, citation markers and all). */
  reply?: { messageId: string; text: string; parts?: UIMessage["parts"]; metadata?: PageWiseMessageMetadata; live?: boolean } | null;
  onDismissReply?: () => void;
  focusNonce: number;
  onDraftChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onStop: () => void;
  onRevealCitation: CitationEnv["onReveal"];
  /** What the answer, or the run at work on one, was asked (58.0). */
  question?: string | null;
  /** An empty conversation's suggestions, as in the panel: under the reader's hand once the box is open (58.0). */
  suggestions?: readonly string[];
}

/** As far as the bar alone reaches into the canvas, at rest or open: the document's end does not move as it opens. */
const BAR_REACH = 68;

interface MarginAskProps {
  ask: MarginAskState;
  path: string;
  totalPages: number;
  onJump: (page: number) => void;
  onOpenAiSettings?: () => void;
  onRevealMessage?: (messageId: string) => void;
  /** An answer is up (59.0): the page makes room for it, and the margin's notes give way to dots. */
  onAnswer?: (up: boolean) => void;
}

/** The last request for the keys that was met: the box comes back with the panel closed, and must not open for an old one. */
let focused = 0;

export function MarginAsk({ ask, path, totalPages, onJump, onOpenAiSettings, onRevealMessage, onAnswer }: MarginAskProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const keepingRef = useRef(false);
  const [keeping, setKeeping] = useState(false);
  const { reply, onRevealCitation, onDraftChange } = ask;
  const { quote, rest } = splitQuote(ask.draft);
  // Said to the run and not taken yet (58.0): the box is empty again, and nothing said that it was heard.
  const said = useSyncExternalStore(subscribeWaitingSteer, waitingSteer);
  const taken = reply?.parts?.flatMap((p) => (p.type === "steering-message" && !isAppNote(p.id) ? [p.parts.map((x) => (x.type === "text" ? x.text : "")).join(" ").trim()] : [])) ?? [];
  const wordsOf = (texts: readonly string[]) => `${t("agent.steerSaid")} ${texts.map((text) => splitQuote(shownWords(text, t)).rest).join(" ")}`;
  const saidNow = ask.busy && said.length > 0 ? wordsOf(said) : "";
  // The margin's answer is kept the way the panel keeps one (v32), and whether it is kept is read
  // from the record (v34) — a Keep in the panel, or a delete in the Record, shows here at once.
  const replyId = reply?.messageId ?? null;
  useEffect(() => {
    keepingRef.current = false;
    setKeeping(false);
  }, [path, replyId]);
  const keptSnapshot = useCallback(() => !!replyId && keptFromMessage(path, replyId).length > 0, [path, replyId]);
  const kept = useSyncExternalStore(subscribeFindings, keptSnapshot);
  const keepable = useMemo(
    () => !!reply && keepPagesFor(reply.text, reply.parts, totalPages).length > 0,
    [reply, totalPages],
  );
  // A red chip's next steps, as in the panel: search the words, or ask again here (D6).
  const citationEnv = useMemo<CitationEnv>(() => {
    const onAsk = (text: string) => { onDraftChange(text); requestAnimationFrame(() => inputRef.current?.focus()); };
    return { path, totalPages, onReveal: onRevealCitation, onSearch: requestOpenDocSearch, onAsk };
  }, [path, totalPages, onRevealCitation, onDraftChange]);

  const sentences = useAnswerSentences(citationEnv, reply && !ask.busy ? reply.text : "");

  // One line, growing to three as the question does (P5).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (!rest) return; // one line: at rest the box is too narrow to measure
    el.style.height = `${Math.min(el.scrollHeight, 3 * (parseFloat(getComputedStyle(el).lineHeight) || 20) + 8)}px`;
  }, [rest]);

  useEffect(() => {
    if (ask.focusNonce === 0 || ask.focusNonce === focused) return;
    const id = requestAnimationFrame(() => {
      focused = ask.focusNonce;
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [ask.focusNonce]);

  const card = !!reply || !!ask.errorMessage || (ask.busy && !!ask.question);
  // Beside the page wherever there is room for it (58.0), or can be once the page moves over; over its corner otherwise.
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<BesidePage>({ tight: false, natural: null, beside: null });
  useLayoutEffect(() => {
    const scroller = stackRef.current?.closest(".preview-canvas-wrap")?.querySelector<HTMLElement>(".pdf-scroller");
    const column = scroller?.querySelector<HTMLElement>(".pdf-scroller-column");
    if (!scroller || !column) return;
    const measure = () => {
      // Read now, not when React asks: a sliding pane has its final width only here.
      const now = besidePage(scroller.clientWidth, pagesInView(scroller, column));
      setRoom((was) => (JSON.stringify(now) === JSON.stringify(was) ? was : now));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const stops = [scroller, column].map((node) => observeSettled(node, measure)); // the column's height is the zoom's
    // Other pages, once the reader has stopped at them.
    let settled: number | undefined;
    const onScroll = () => {
      window.clearTimeout(settled);
      settled = window.setTimeout(measure, 200);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      stops.forEach((stop) => stop());
      window.clearTimeout(settled);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [path]);
  const beside = card ? room.beside : null;
  useLayoutEffect(() => {
    onAnswer?.(card);
    return () => onAnswer?.(false);
  }, [card, onAnswer]);

  // The page moves over for the answer, and otherwise gives way under it (45.0): the
  // stack's reach into the canvas becomes room after the last page.
  const shift = beside?.shift ?? 0;
  useEffect(() => {
    const stack = stackRef.current;
    const wrap = stack?.closest<HTMLElement>(".preview-canvas-wrap");
    if (!stack || !wrap) return;
    // On each that uses it (61.0): handed down with `inherit`, WebKit never heard of a change, and the answer
    // was drawn over the page that had not moved.
    const users = [...wrap.querySelectorAll<HTMLElement>(".pdf-scroller, .pdf-scroller-column, .pdf-scroller-tail")];
    const set = (name: string, value: string | null) => users.forEach((el) => el.style.setProperty(name, value));
    const publish = () => {
      const reach = beside || !card ? BAR_REACH : wrap.getBoundingClientRect().bottom - stack.getBoundingClientRect().top;
      set("--margin-ask-clearance", `${Math.max(0, Math.round(reach))}px`);
    };
    publish();
    set("--page-shift", `${-shift}px`);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    ro?.observe(stack);
    ro?.observe(wrap);
    return () => {
      ro?.disconnect();
      set("--margin-ask-clearance", null);
      set("--page-shift", null);
    };
  }, [beside, card, path, shift]);

  // A word in the page's own margin until it is wanted (58.0): never over what is being read.
  const resting = !card && !ask.busy && !ask.draft.trim();

  // Not over a draft: a question that never went is back in the bar, and Retry would ask the one before it.
  const failed = ask.onRetry && !ask.draft.trim() ? splitQuote(ask.failedQuestion ?? "").rest : "";

  const column = beside ?? room.natural ?? undefined;
  const question = splitQuote(ask.question ?? "").rest;
  const status = ask.busy && (saidNow || ask.progress || !reply?.live) && (
    <span className="margin-ask-status" aria-live="polite">
      <span className="margin-ask-dot" aria-hidden />
      {saidNow || ask.progress || t("agent.thinking")}
    </span>
  );
  // An error first, then the answer that may stand under it.
  const onDismiss = ask.errorMessage ? ask.onDismissError : ask.onDismissReply;
  const suggestions = resting && !quote ? (ask.suggestions ?? []) : [];

  return (
    <div
      ref={stackRef}
      className="margin-ask-stack"
      data-rest={resting || undefined}
      data-tight={room.tight || undefined}
      data-beside={!!beside || undefined}
      style={column && ({ "--ask-width": `${column.width}px` } as React.CSSProperties)}
      onClick={(e) => e.stopPropagation()}
    >
      {suggestions.length > 0 && (
        // Pressing one must not take the focus that keeps the list open: a button gets none of its own on macOS.
        <div className="float margin-ask-suggest" onMouseDown={(e) => e.preventDefault()}>
          {suggestions.map((s) => (
            <ListRow key={s} className="empty-example-chip" label={s} onClick={() => ask.onSubmit(s)} />
          ))}
        </div>
      )}
      {/* Streams as it is written (P2); announced once it is done. */}
      {card && (
        <div className={`margin-reply-card${beside ? "" : " float"}`} role="status" aria-live={ask.busy ? "off" : "polite"}>
          {/* The panel's own renderer and contexts: lists, tables and checked
              citation chips survive, bounded and scrolled (v31.1). */}
          <div className="margin-reply-text" onScroll={(e) => e.currentTarget.toggleAttribute("data-scrolled", e.currentTarget.scrollTop > 1)}>
            {(failed || question) && <h2 className="margin-ask-question">{failed || question}</h2>}
            {taken.length > 0 && <p className="margin-ask-said">{wordsOf(taken)}</p>}
            {status}
            {reply && (
              <PageRefContext.Provider value={onJump}>
                <CitationContext.Provider value={citationEnv}>
                  <Markdown live={reply.live}>{reply.text}</Markdown>
                  {!ask.busy && <MarginNotes sentences={sentences} parts={reply.parts} metadata={reply.metadata} onRetry={ask.onRetry} />}
                </CitationContext.Provider>
              </PageRefContext.Provider>
            )}
            {ask.errorMessage && (
              <p className="margin-ask-error" role="alert">
                {ask.errorMessage}
              </p>
            )}
          </div>
          {(!ask.busy || onDismiss) && <div className="margin-reply-actions">
            <AnswerConcerns sentences={sentences} />
            {failed && (
              <Button variant="secondary" size="sm" disabled={ask.busy} onClick={() => ask.onRetry?.()}>
                {t("agent.retry")}
              </Button>
            )}
            {ask.errorMessage && onOpenAiSettings && (
              <Button variant="ghost" size="sm" onClick={onOpenAiSettings}>
                {t("settings.title")}
              </Button>
            )}
            {reply && !ask.busy && keepable && (
              <Button
                variant="ghost"
                size="sm"
                disabled={kept || keeping}
                onClick={() => {
                  if (keepingRef.current || kept) return;
                  keepingRef.current = true;
                  setKeeping(true);
                  void keepAnswer(path, totalPages, reply.messageId, reply.text, reply.parts).finally(() => {
                    keepingRef.current = false;
                    setKeeping(false);
                  });
                }}
              >
                {kept ? t("record.keptShort") : t("record.keepShort")}
              </Button>
            )}
            {reply && onRevealMessage && (
              <Button variant="ghost" size="sm" onClick={() => onRevealMessage(reply.messageId)}>
                {t("gutter.openInChat")}
              </Button>
            )}
            {onDismiss && (
              <Button variant="ghost" size="sm" icon aria-label={t("common.dismiss")} onClick={onDismiss}>
                <X size={14} />
              </Button>
            )}
          </div>}
        </div>
      )}
      <form
        className="float margin-ask-bar"
        onSubmit={(e) => {
          e.preventDefault();
          // A passage alone is not a question yet (53.0): Send waits for the reader's words.
          if (rest.trim()) ask.onSubmit(ask.draft.trim());
        }}
      >
        {quote && <QuoteChip text={quote} onRemove={() => onDraftChange(rest)} />}
        {!card && status}
        <span className="margin-ask-small" aria-hidden>
          <MessageCircle size={16} />
          <span>{t("agent.ask")}</span>
          <kbd>/</kbd>
        </span>
        <TextArea
          ref={inputRef}
          size="sm"
          rows={1}
          className="margin-ask-input"
          value={rest}
          placeholder={ask.busy ? t("agent.placeholderSteer") : quote ? t("agent.placeholderQuote") : t("agent.placeholder")}
          aria-label={t("agent.placeholder")}
          onChange={(e) => onDraftChange(withQuote(quote, e.target.value))}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            // Deleting back past the question's first letter takes the passage away too, and so does Escape before it.
            if ((e.key === "Backspace" || e.key === "Escape") && quote && !rest) {
              e.preventDefault();
              return onDraftChange("");
            }
            if (e.key === "Escape" && !rest && ask.busy) return ask.onStop();
            if (e.key === "Escape" && !rest && ask.onDismissReply) return ask.onDismissReply();
            // Then it leaves the box, the draft in it, and the page has the keys (56.0).
            if (e.key === "Escape") return focusReader();
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        {ask.busy ? (
          <>
            {rest.trim() && (
              <Button type="submit" variant="secondary" size="sm">
                {t("agent.steer")}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => {
              ask.onStop();
              inputRef.current?.focus(); // the button goes, and the keys went with it
            }}>
              {t("agent.stop")}
            </Button>
          </>
        ) : (
          <Button type="submit" variant="primary" size="md" icon className="ask-send" title={t("agent.send")} aria-label={t("agent.send")} disabled={!rest.trim()}>
            <ArrowUp size={16} strokeWidth={2.25} aria-hidden />
          </Button>
        )}
      </form>
    </div>
  );
}
