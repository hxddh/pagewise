import { memo, useState } from "react";
import type { UIMessage } from "ai";
import { useI18n } from "../../i18n";
import { MessageAssistantFooter } from "../../components/MessageAssistantFooter";
import { MessageContent } from "../../components/MessageContent";
import { Button } from "../../components/ui/Button";
import { TextArea } from "../../components/ui/Field";
import { QuoteChip } from "../../components/QuoteChip";
import { extractUserText } from "../../lib/messages-utils";
import { setDraft, useDraft } from "../../lib/drafts";
import { taskOfMessage } from "../../lib/asked-task";
import { splitQuote, withQuote } from "../../lib/quoted-draft";
import { assistantFooterShown, type PageWiseUIMessage } from "../../lib/message-metadata";
import type { VerifiedSentence } from "../../lib/answer-sentences";

export interface MessageRowProps {
  /** The document it is about: a question being edited is kept with it. */
  path?: string;
  message: UIMessage;
  /** The answer currently being written. */
  live: boolean;
  /** The newest answer, settling after a run. */
  settling: boolean;
  /** The activity line while this live answer has no text yet. */
  activity: string | null;
  /** Regenerate is offered on this row (it is the newest answer). */
  canRegenerate: boolean;
  onRegenerate: (readAll?: boolean) => void;
  /** Keep a claim from this answer in the record. Absent with no document. */
  onKeep?: (claim: string, pages: number[], source: { body: string; messageId: string }) => void;
  /** Keep the answer's verified sentences, one record entry each. */
  onKeepVerified?: (sentences: VerifiedSentence[], messageId: string) => void;
  /** Rewrite this question. Absent when editing is not offered on this row. */
  onEdit?: (messageId: string, text: string) => Promise<boolean>;
  /** Read the latest provider error, for an edit whose resend just failed. */
  readEditError: () => string | undefined;
  /** Anything running: while true, an edit cannot be resubmitted. */
  interactionBusy: boolean;
}

/**
 * One turn in the conversation: its content, its footer, and the edit form on
 * a question (the one thing genuinely per-message). Everything else — whether
 * a run is live, whether this is the newest answer, whether claims can be
 * kept — is the conversation's, and arrives as props from MessageList.
 */
export const MessageRow = memo(function MessageRow({
  path = "",
  message,
  live,
  settling,
  activity,
  canRegenerate,
  onRegenerate,
  onKeep,
  onKeepVerified,
  onEdit,
  readEditError,
  interactionBusy,
}: MessageRowProps) {
  const { t } = useI18n();
  /** The reader opened the form here. It is open too where they left it with something typed. */
  const [opened, setOpened] = useState(false);
  const kept = useDraft(path, "question", message.id);
  const editing = opened || kept !== undefined;
  const asked = extractUserText(message);
  const draft = kept ?? asked;
  const keep = (text: string | undefined) => setDraft(path, "question", text === asked ? undefined : text, message.id);
  const type = (text: string) => {
    setOpened(true);
    keep(text);
  };
  const [editError, setEditError] = useState<string | null>(null);

  const { quote, rest } = splitQuote(draft);

  const assistant = message.role === "assistant";

  function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!onEdit || interactionBusy) return;
    const text = draft.trim();
    if (!rest.trim()) return;
    setEditError(null);
    // The question shows as asked while its answer is written; a resend that fails opens the form
    // again with the reader's words in it (51.0: it stayed open until the answer was finished).
    setOpened(false);
    keep(undefined);
    void onEdit(message.id, text).then((ok) => {
      if (ok) return;
      type(text);
      // The agent error state settles a render after the reject; read it next
      // frame so the real provider message shows, not the generic fallback.
      requestAnimationFrame(() => setEditError(readEditError() ?? t("agent.editFailed")));
    });
  }

  return (
    <div
      data-message-id={message.id}
      // Programmatically focusable only: keyboard navigation moves focus here,
      // but Tab must not walk every turn of a long conversation on the way to
      // the composer.
      tabIndex={-1}
      className={`message ${message.role}`}
    >
      {assistant ? (
        <>
          <MessageContent
            message={message}
            markdown
            live={live}
            settling={settling}
            activity={activity}
            provenanceInFooter={assistantFooterShown(message, live)}
          />
          <MessageAssistantFooter
            message={message as PageWiseUIMessage}
            onKeep={onKeep}
            onKeepVerified={onKeepVerified}
            live={live}
            canRegenerate={canRegenerate}
            onRegenerate={onRegenerate}
          />
        </>
      ) : editing ? (
        <form className="message-edit-form" onSubmit={submitEdit}>
          {quote && <QuoteChip text={quote} onRemove={() => type(rest)} />}
          <TextArea
            className="message-edit-input"
            value={rest}
            onChange={(e) => type(withQuote(quote, e.target.value))}
            rows={3}
            // Not where it was left: the reader is reading.
            autoFocus={opened}
          />
          <div className="message-edit-actions">
            <Button type="submit" variant="primary" size="md" disabled={interactionBusy || !onEdit}>
              {t("agent.resend")}
            </Button>
            <Button
              variant="secondary" size="sm"
              onClick={() => {
                setOpened(false);
                keep(undefined);
                setEditError(null);
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>
          {editError && (
            <p className="message-edit-error" role="alert">
              {editError}
            </p>
          )}
        </form>
      ) : (
        <>
          <MessageContent message={message} />
          {/* A checklist's instructions are the app's: there are no words of the reader's to edit (59.0). */}
          {onEdit && !interactionBusy && !taskOfMessage(message, t) && (
            <Button
              variant="ghost" size="sm"
              className="message-edit-trigger"
              onClick={() => {
                setOpened(true);
                setEditError(null);
              }}
            >
              {t("agent.editMessage")}
            </Button>
          )}
        </>
      )}
    </div>
  );
});
