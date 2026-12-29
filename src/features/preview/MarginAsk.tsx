import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { UIMessage } from "ai";
import { ArrowUp, X } from "lucide-react";
import { keepAnswer, keepPagesFor } from "../../lib/keep-answer";
import { keptFromMessage, subscribeFindings } from "../../lib/finding-store";
import { useI18n } from "../../i18n";
import { hideWhileReadingOn } from "./hide-while-reading";
import { isImeComposing } from "../../lib/ime";
import { Markdown, PageRefContext } from "../../components/Markdown";
import { Button } from "../../components/ui/Button";
import { TextArea } from "../../components/ui/Field";
import { QuoteChip } from "../../components/QuoteChip";
import { splitQuote, withQuote } from "../../lib/quoted-draft";
import { subscribeWaitingSteer, waitingSteer } from "../../lib/agent-steering";
import { requestOpenDocSearch } from "../../lib/events";
import { CitationContext, type CitationEnv } from "../../components/CitationChip";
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
  onRetry?: () => void;
  /** The latest answer, as the model wrote it (markdown, citation markers and all). */
  reply?: { messageId: string; text: string; parts?: UIMessage["parts"]; live?: boolean } | null;
  onDismissReply?: () => void;
  focusNonce: number;
  onDraftChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onStop: () => void;
  onRevealCitation: CitationEnv["onReveal"];
  /** An empty conversation's prompt: this page's first suggested question (P4). */
  placeholder?: string;
}

interface MarginAskProps {
  ask: MarginAskState;
  path: string;
  totalPages: number;
  onJump: (page: number) => void;
  onOpenAiSettings?: () => void;
  onRevealMessage?: (messageId: string) => void;
  /** A page or a pair fills the view. */
  wholePages?: boolean;
}

export function MarginAsk({ ask, path, totalPages, onJump, onOpenAiSettings, onRevealMessage, wholePages = false }: MarginAskProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const keepingRef = useRef(false);
  const [keeping, setKeeping] = useState(false);
  const { reply, onRevealCitation, onDraftChange } = ask;
  const { quote, rest } = splitQuote(ask.draft);
  // Said to the run and not taken yet (58.0): the box is empty again, and nothing said that it was heard.
  const said = useSyncExternalStore(subscribeWaitingSteer, waitingSteer);
  const saidNow = ask.busy && said.length > 0 ? `${t("agent.steerSaid")} ${said.map((text) => splitQuote(text).rest).join(" ")}` : "";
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

  // One line, growing to three as the question does (P5).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 3 * (parseFloat(getComputedStyle(el).lineHeight) || 20) + 8)}px`;
  }, [ask.draft]);

  useEffect(() => {
    if (ask.focusNonce === 0) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [ask.focusNonce]);

  // The page gives way rather than sitting under the card (45.0): the stack's
  // reach into the canvas becomes room after the last page.
  const stackRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const stack = stackRef.current;
    const wrap = stack?.closest<HTMLElement>(".preview-canvas-wrap");
    if (!stack || !wrap) return;
    const publish = () => {
      // The room is the full bar's, or the end of the document would move as the bar does.
      if (stack.dataset.away) return;
      const reach = Math.max(0, Math.round(wrap.getBoundingClientRect().bottom - stack.getBoundingClientRect().top));
      wrap.style.setProperty("--margin-ask-clearance", `${reach}px`);
    };
    publish();
    if (typeof ResizeObserver === "undefined") return () => wrap.style.removeProperty("--margin-ask-clearance");
    const ro = new ResizeObserver(publish);
    ro.observe(stack);
    ro.observe(wrap);
    return () => {
      ro.disconnect();
      wrap.style.removeProperty("--margin-ask-clearance");
    };
  }, []);

  // Out of the way while the reader reads on (48.0): it goes as the page is
  // scrolled down, rests small when the scroll stops (51.0), and is back once it turns
  // or the pointer comes near. Never while it holds something: a draft, a run, an answer, an error.
  const holds = ask.busy || !!ask.draft.trim() || !!reply || !!ask.errorMessage;
  useEffect(() => {
    const stack = stackRef.current;
    const wrap = stack?.closest<HTMLElement>(".preview-canvas-wrap");
    if (!stack || !wrap || holds) return;
    return hideWhileReadingOn(wrap, stack, wholePages);
  }, [holds, wholePages]);

  // Not over a draft: a question that never went is back in the bar, and Retry would ask the one before it.
  const failed = ask.onRetry && !ask.draft.trim() ? splitQuote(ask.failedQuestion ?? "").rest : "";

  return (
    <div ref={stackRef} className="margin-ask-stack" onClick={(e) => e.stopPropagation()}>
      {ask.errorMessage && (
        <div className="float float-small margin-ask-notice margin-ask-notice-error" role="alert">
          <span className="margin-ask-notice-text">
            {failed && <span className="margin-ask-notice-question" title={failed}>{failed}</span>}
            {ask.errorMessage}
          </span>
          {failed && (
            <Button variant="secondary" size="sm" disabled={ask.busy} onClick={ask.onRetry}>
              {t("agent.retry")}
            </Button>
          )}
          {onOpenAiSettings && (
            <Button variant="ghost" size="sm" onClick={onOpenAiSettings}>
              {t("settings.title")}
            </Button>
          )}
          {ask.onDismissError && (
            <Button variant="ghost" size="sm" icon aria-label={t("common.dismiss")} onClick={ask.onDismissError}>
              <X size={14} />
            </Button>
          )}
        </div>
      )}
      {/* Streams as it is written (P2); announced once it is done. */}
      {reply && (
        <div className="float margin-reply-card" role="status" aria-live={ask.busy ? "off" : "polite"}>
          {/* The panel's own renderer and contexts: lists, tables and checked
              citation chips survive, bounded and scrolled (v31.1). */}
          <PageRefContext.Provider value={onJump}>
            <CitationContext.Provider value={citationEnv}>
              <div className="margin-reply-text">
                <Markdown live={reply.live}>{reply.text}</Markdown>
              </div>
            </CitationContext.Provider>
          </PageRefContext.Provider>
          <div className="margin-reply-actions">
            {!ask.busy && keepable && (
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
            {onRevealMessage && (
              <Button variant="ghost" size="sm" onClick={() => onRevealMessage(reply.messageId)}>
                {t("gutter.openInChat")}
              </Button>
            )}
            {ask.onDismissReply && (
              <Button variant="ghost" size="sm" icon aria-label={t("common.dismiss")} onClick={ask.onDismissReply}>
                <X size={14} />
              </Button>
            )}
          </div>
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
        {ask.busy && (saidNow || ask.progress || !reply?.live) && (
          <span className="margin-ask-status" aria-live="polite">
            <span className="margin-ask-dot" aria-hidden />
            {saidNow || ask.progress || t("agent.thinking")}
          </span>
        )}
        <span className="margin-ask-small" aria-hidden>{t("agent.placeholder")}</span>
        <TextArea
          ref={inputRef}
          size="sm"
          rows={1}
          className="margin-ask-input"
          value={rest}
          placeholder={ask.busy ? t("agent.placeholderSteer") : quote ? t("agent.placeholderQuote") : ask.placeholder || t("agent.placeholder")}
          aria-label={t("agent.placeholder")}
          onChange={(e) => onDraftChange(withQuote(quote, e.target.value))}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            // Deleting back past the question's first letter takes the passage away too, and so does Escape before it.
            if ((e.key === "Backspace" || e.key === "Escape") && quote && !rest) {
              e.preventDefault();
              return onDraftChange("");
            }
            if (e.key === "Escape" && !rest && !ask.busy && ask.onDismissReply) return ask.onDismissReply();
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
            <Button type="button" variant="ghost" size="sm" onClick={ask.onStop}>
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
