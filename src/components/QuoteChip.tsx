import { X } from "lucide-react";
import { useI18n } from "../i18n";
import { splitCut } from "../lib/quote-cut";
import { Button } from "./ui/Button";

/** Longer than this, a tooltip covers the page it is about. */
const TITLE_CHARS = 600;

/** The passage a question is about: two lines of it, more on hover (52.0), and how much of it goes along when not all. */
export function QuoteChip({ text: quote, onRemove }: { text: string; onRemove?: () => void }) {
  const { t } = useI18n();
  const { text, cut } = splitCut(quote);
  return (
    <div className="quote-chip" title={text.length > TITLE_CHARS ? `${text.slice(0, TITLE_CHARS)}…` : text}>
      <div className="quote-chip-body">
        <span className="quote-chip-text">{text}</span>
        {cut && <span className="quote-chip-cut">{t("agent.quoteCut", cut)}</span>}
      </div>
      {onRemove && (
        // The box keeps the caret: the reader goes on with the question.
        <Button type="button" variant="ghost" size="sm" icon aria-label={t("common.dismiss")} onMouseDown={(e) => e.preventDefault()} onClick={onRemove}>
          <X size={13} aria-hidden />
        </Button>
      )}
    </div>
  );
}
