import { useSyncExternalStore } from "react";
import { useI18n } from "../i18n";
import { readingSection, subscribeReadingSection } from "../lib/reading-section";
import { buildSmartStarters } from "../lib/smart-starters";
import type { LoadedDocument } from "../lib/types";
import { EmptyState } from "./EmptyState";
import { Button } from "./ui/Button";
import { ListRow } from "./ui/ListRow";

// The chat panel's empty state, apart from `EmptyState` since 47.0: its
// starters read the marks store and the outline, which the welcome screen's
// recents list (an `EmptyState` too) must not bring into the cold boot.

interface ChatEmptyStateProps {
  hasApiKey: boolean;
  agentToolsSupported?: boolean;
  settingsReady: boolean;
  hasDocument: boolean;
  doc?: LoadedDocument | null;
  totalPages?: number;
  /** The page the reader is on, so the first suggestion can be about it. */
  previewPage?: number;
  onConfigureApi: () => void;
  onExamplePrompt?: (text: string, options?: { editOnly?: boolean }) => void;
  /**
   * The reader asked something before any provider was connected, and it is
   * waiting in the composer to go out once one is (24.0).
   */
  questionQueued?: boolean;
}

/**
 * The chat panel's empty state: which of the three shapes above it gets, and
 * with which copy. This is the policy, not a second rendering — every branch
 * below returns the same `EmptyState`.
 */
export function ChatEmptyState({
  hasApiKey,
  agentToolsSupported = true,
  settingsReady,
  hasDocument,
  doc,
  totalPages,
  previewPage,
  onConfigureApi,
  onExamplePrompt,
  questionQueued = false,
}: ChatEmptyStateProps) {
  const { t } = useI18n();
  const reading = useSyncExternalStore(subscribeReadingSection, () => (doc ? readingSection(doc.path) : undefined));

  // A document open and no provider (24.0). This was one grey line, while the
  // composer below looked ready and Enter only opened Settings; DeepSeek was
  // preselected there and nothing said page text would leave the machine. A
  // reader deciding whether to connect anything needs three facts here: what
  // already works without AI, the one control that connects it, and what will
  // be sent once it does. The composer's own "Configure AI" button is gone, so
  // this is the single control for it, not a second one.
  if (settingsReady && !hasApiKey && hasDocument) {
    return (
      <EmptyState variant="compact" className="empty-connect">
        <p className="empty-lead">{t("empty.connectLead")}</p>
        <p className="empty-connect-note">{t("empty.worksWithoutAi")}</p>
        <Button variant="primary" size="md" className="empty-connect-btn" onClick={onConfigureApi}>
          {t("empty.connectAi")}
        </Button>
        <p className="empty-connect-note">{t("empty.whatIsSent")}</p>
        {questionQueued && (
          <p className="empty-connect-queued" role="status">
            {t("empty.questionQueued")}
          </p>
        )}
      </EmptyState>
    );
  }

  if (settingsReady && !hasApiKey) {
    return (
      <EmptyState variant="compact">
        <p className="empty-lead">{t("empty.agentLead")}</p>
        <Button variant="link" size="md" onClick={onConfigureApi}>
          {t("empty.configureInline")}
        </Button>
      </EmptyState>
    );
  }

  if (settingsReady && hasApiKey && !agentToolsSupported) {
    return (
      <EmptyState variant="compact">
        <p className="empty-lead">{t("empty.agentToolsLead")}</p>
        <Button variant="link" size="md" onClick={onConfigureApi}>
          {t("empty.configureInline")}
        </Button>
      </EmptyState>
    );
  }

  if (!hasDocument) {
    return (
      <EmptyState variant="compact">
        <p className="empty-lead">{t("empty.waitingDoc")}</p>
      </EmptyState>
    );
  }

  // Three suggestions, no heading (16.0). "Ready to ask / type below or pick a
  // suggestion" described the panel to the reader instead of letting them
  // start; five examples, two of them the same summary, were a menu to read.
  //
  // The first one is about the page in view (17.0): a reader who has turned to
  // page 9 and opened the panel is asking about page 9, and the most useful
  // first chip is that question spelled out, not a generic one about the whole
  // document. It falls back to the document-level suggestion without a page.
  const examples = buildSmartStarters(doc, previewPage, totalPages, t, reading);
  const starterHint = t("empty.starterHint");
  return (
    <EmptyState variant="minimal">
      {onExamplePrompt && (
        <div className="empty-examples">
          {examples.map((example) => (
            <ListRow
              key={example}
              className="empty-example-chip"
              label={example}
              title={starterHint}
              onClick={(e) => onExamplePrompt(example, { editOnly: e.shiftKey })}
            />
          ))}
        </div>
      )}
    </EmptyState>
  );
}
