import { X } from "lucide-react";
import { useI18n } from "../i18n";
import { Button } from "./ui/Button";

/** The passage a question is about: two lines of it, whole on hover (52.0). */
export function QuoteChip({ text, onRemove }: { text: string; onRemove?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="quote-chip" title={text}>
      <span className="quote-chip-text">{text}</span>
      {onRemove && (
        <Button type="button" variant="ghost" size="sm" icon aria-label={t("common.dismiss")} onClick={onRemove}>
          <X size={13} aria-hidden />
        </Button>
      )}
    </div>
  );
}
