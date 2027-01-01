import type { RefObject } from "react";
import { useEffect, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import { useI18n } from "../../i18n";
import { Button } from "../../components/ui/Button";
import { TextArea } from "../../components/ui/Field";
import { QuoteChip } from "../../components/QuoteChip";
import { splitQuote, withQuote } from "../../lib/quoted-draft";
import { hasSeenComposerHint, markComposerHintSeen } from "../../lib/onboarding-hints";
import { focusReader } from "../../lib/preview-actions";

/**
 * Put the caret at the end of the composer's text: "Ask about this" fills the
 * composer, and a caret landing in front of the quoted passage would turn
 * "type your question" into "type, then move the caret".
 */
export function focusComposerInput(el: HTMLTextAreaElement | null): void {
  if (!el) return;
  el.focus();
  const end = el.value.length;
  try {
    el.setSelectionRange(end, end);
  } catch {
    // A hidden or detached textarea may refuse the range; focus is enough.
  }
}

export interface ComposerProps {
  draft: string;
  onDraftChange: (value: string) => void;
  /**
   * Attempt a send. Resolves true when the text left the composer — a new run
   * started, or a correction reached the run already going.
   */
  onSend: (text: string) => Promise<boolean>;
  /** A stream is open; agentBusy is any run at all (incl. the send phase). */
  busy: boolean;
  agentBusy: boolean;
  /** The document is loading; the input is disabled. */
  loading: boolean;
  hasApiKey: boolean;
  hasDocument: boolean;
  onStop: () => void;
  /** The textarea, so "Ask about this" can put the caret in it. */
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}

const COMPOSER_MAX_HEIGHT = 200;

/** The agent's code, loaded when the reader starts typing (outside the component, which the compiler cannot lower an `import()` in). */
function warmAgent(): void {
  void import("../../hooks/useDocAgent")
    .then((m) => m.warmDocAgentInIdle())
    .catch(() => {});
}

/**
 * The input, and everything that is about the input: the once-only keyboard
 * line, the height driven by the draft, and the late-correction hand-back. The send
 * itself is the panel's — whether a correction goes to the running agent or
 * starts a run of its own is about the run, not the box.
 */
export function Composer({
  draft,
  onDraftChange,
  onSend,
  busy,
  agentBusy,
  loading,
  hasApiKey,
  hasDocument,
  onStop,
  textareaRef,
}: ComposerProps) {
  const { t } = useI18n();
  const { quote, rest } = splitQuote(draft);
  const [hintRoom] = useState(() => !hasSeenComposerHint());
  const [showHint, setShowHint] = useState(hintRoom);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }, [draft, textareaRef]);

  async function submit() {
    // A quoted passage alone is not a question yet (53.0).
    if (!rest.trim()) return;
    const text = draft.trim();
    let sent = false;
    try {
      sent = await onSend(text);
    } catch {
      sent = false;
    }
    if (sent) {
      // The one-time keyboard line under the input has done its job.
      markComposerHintSeen();
      setShowHint(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submit();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Ignore Enter while an IME composition is active (critical for CJK input).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Deleting back past the question's start takes the passage away, and so does Escape with nothing asked yet.
    if ((e.key === "Backspace" || e.key === "Escape") && quote && !rest) {
      e.preventDefault();
      return onDraftChange("");
    }
    // Then it leaves the box, the draft in it, and the page has the keys (56.0). A panel over the page closes with it.
    // It stops the answer being written (60.0), and with none it leaves the box.
    if (e.key === "Escape" && !rest && busy) return onStop();
    if (e.key === "Escape") return focusReader();
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <form className="composer" onSubmit={handleSubmit}>
      {quote && <QuoteChip text={quote} onRemove={() => onDraftChange(rest)} />}
      <TextArea
        ref={textareaRef}
        value={rest}
        onChange={(e) => onDraftChange(withQuote(quote, e.target.value))}
        onFocus={warmAgent}
        onKeyDown={handleKeyDown}
        placeholder={
          busy
            ? t("agent.placeholderSteer")
            : !hasDocument
              ? t("agent.placeholderNoDoc")
              : hasApiKey
                ? t(quote ? "agent.placeholderQuote" : "agent.placeholder")
                : t("agent.placeholderNoKey")
        }
        rows={1}
        disabled={loading}
      />
      {/* Its room stays when it goes (56.0): the box dropped 12px as the first answer began. */}
      {hintRoom && <span className="composer-hint">{showHint ? t("agent.hint") : null}</span>}
      <div className="composer-footer">
        {(busy || agentBusy) && !rest.trim() ? (
          <Button variant="secondary" size="md" icon className="ask-send" title={t("agent.stop")} aria-label={t("agent.stop")} onClick={() => {
            onStop();
            textareaRef.current?.focus(); // the button goes, and the keys went with it
          }}>
            <Square size={11} fill="currentColor" aria-hidden />
          </Button>
        ) : busy && rest.trim() ? (
          // Typing during a run turns Stop into Steer: the same key, and the
          // run it replaces keeps every page it already read.
          <Button type="submit" variant="primary" size="md" icon className="ask-send" title={t("agent.steer")} aria-label={t("agent.steer")} disabled={loading || !hasDocument}>
            <ArrowUp size={16} strokeWidth={2.25} aria-hidden />
          </Button>
        ) : (
          // Send, with or without a provider (24.0). Without one this button
          // used to read "Configure AI" and Enter opened Settings — the box
          // looked ready and was not. Now a question sent before AI is
          // connected opens Settings and waits in the box, going out once a
          // provider is (ChatPanel). The empty state above carries "Connect AI".
          <Button
            type="submit"
            variant="primary"
            size="md"
            icon
            className="ask-send"
            title={t("agent.send")}
            aria-label={t("agent.send")}
            disabled={!rest.trim() || loading || !hasDocument}
          >
            <ArrowUp size={16} strokeWidth={2.25} aria-hidden />
          </Button>
        )}
      </div>
    </form>
  );
}
