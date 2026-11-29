import { useEffect, useMemo, useRef } from "react";
import { useI18n } from "../../i18n";
import { isImeComposing } from "../../lib/ime";
import { Markdown, PageRefContext } from "../../components/Markdown";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Field";
import { CitationContext, type CitationEnv } from "../../components/CitationChip";

/** The Living Margin's ask bar when the chat column is closed, and the answer it got. */
export interface MarginAskState {
  visible: boolean;
  draft: string;
  busy: boolean;
  progress?: string | null;
  errorMessage?: string | null;
  onDismissError?: () => void;
  /** The latest answer, as the model wrote it (markdown, citation markers and all). */
  reply?: { messageId: string; text: string } | null;
  onDismissReply?: () => void;
  focusNonce: number;
  onDraftChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onStop: () => void;
  onDismiss?: () => void;
  onRevealCitation?: CitationEnv["onReveal"];
}

interface MarginAskProps {
  ask: MarginAskState;
  path: string;
  totalPages: number;
  onJump: (page: number) => void;
  onOpenAiSettings?: () => void;
  onRevealMessage?: (messageId: string) => void;
}

export function MarginAsk({ ask, path, totalPages, onJump, onOpenAiSettings, onRevealMessage }: MarginAskProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const reply = ask.reply;
  const onRevealCitation = ask.onRevealCitation;
  const citationEnv = useMemo<CitationEnv>(
    () => ({ path, totalPages, onReveal: onRevealCitation ?? ((page) => onJump(page)) }),
    [path, totalPages, onRevealCitation, onJump],
  );

  useEffect(() => {
    if (ask.focusNonce === 0) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [ask.focusNonce]);

  return (
    <div className="margin-ask-stack" onClick={(e) => e.stopPropagation()}>
      {ask.errorMessage && (
        <div className="margin-ask-notice margin-ask-notice-error" role="alert">
          <span className="margin-ask-notice-text">{ask.errorMessage}</span>
          {onOpenAiSettings && (
            <Button variant="ghost" size="sm" onClick={onOpenAiSettings}>
              {t("settings.title")}
            </Button>
          )}
          {ask.onDismissError && (
            <Button variant="ghost" size="sm" icon aria-label={t("agent.dismissError")} onClick={ask.onDismissError}>
              ×
            </Button>
          )}
        </div>
      )}
      {!ask.busy && reply && (
        <div className="margin-reply-card" role="status" aria-live="polite">
          {/* The panel's own renderer and contexts: lists, tables and checked
              citation chips survive, bounded and scrolled (v31.1). */}
          <PageRefContext.Provider value={onJump}>
            <CitationContext.Provider value={citationEnv}>
              <div className="margin-reply-text">
                <Markdown>{reply.text}</Markdown>
              </div>
            </CitationContext.Provider>
          </PageRefContext.Provider>
          <div className="margin-reply-actions">
            {onRevealMessage && (
              <Button variant="ghost" size="sm" onClick={() => onRevealMessage(reply.messageId)}>
                {t("gutter.openInChat")}
              </Button>
            )}
            {ask.onDismissReply && (
              <Button variant="ghost" size="sm" icon aria-label={t("common.dismiss")} onClick={ask.onDismissReply}>
                ×
              </Button>
            )}
          </div>
        </div>
      )}
      <form
        className="margin-ask-bar"
        onSubmit={(e) => {
          e.preventDefault();
          const text = ask.draft.trim();
          if (text) ask.onSubmit(text);
        }}
      >
        {ask.busy && (
          <span className="margin-ask-status" aria-live="polite">
            <span className="margin-ask-dot" aria-hidden />
            {ask.progress || t("agent.thinking")}
          </span>
        )}
        <Input
          ref={inputRef}
          size="sm"
          className="margin-ask-input"
          value={ask.draft}
          placeholder={ask.busy ? t("agent.placeholderSteer") : t("zen.ask")}
          aria-label={t("zen.ask")}
          onChange={(e) => ask.onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Escape" && ask.onDismiss) {
              e.stopPropagation();
              ask.onDismiss();
            }
          }}
        />
        {ask.busy ? (
          <>
            {ask.draft.trim() && (
              <Button type="submit" variant="secondary" size="sm">
                {t("agent.steer")}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={ask.onStop}>
              {t("agent.stop")}
            </Button>
          </>
        ) : (
          <Button type="submit" variant="primary" size="sm" disabled={!ask.draft.trim()}>
            {t("agent.send")}
          </Button>
        )}
      </form>
    </div>
  );
}
