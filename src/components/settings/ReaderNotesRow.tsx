import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { loadReaderNotes, MAX_READER_NOTES, saveReaderNotes } from "../../lib/reader-notes";
import { TextArea } from "../ui/Field";

/**
 * What the reader tells the assistant about themselves (45.0), kept across
 * documents. Saved as it is written (after a pause) and when the field is
 * left; only the reader writes here — see `reader-notes.ts`.
 */
export function ReaderNotesRow() {
  const { t } = useI18n();
  const id = useId();
  const [notes, setNotes] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    void loadReaderNotes().then((n) => {
      if (alive) setNotes(n);
    });
    return () => {
      alive = false;
      window.clearTimeout(timer.current);
      if (pending.current !== null) void saveReaderNotes(pending.current);
    };
  }, []);

  const flush = () => {
    window.clearTimeout(timer.current);
    if (pending.current === null) return;
    const text = pending.current;
    pending.current = null;
    void saveReaderNotes(text);
  };

  return (
    <div className="settings-notes">
      <label className="settings-row-title" htmlFor={id}>
        {t("settings.readerNotes")}
      </label>
      <span className="settings-row-hint" id={`${id}-hint`}>
        {t("settings.readerNotesHint")}
      </span>
      <TextArea
        id={id}
        size="sm"
        rows={3}
        className="settings-notes-input"
        aria-describedby={`${id}-hint`}
        maxLength={MAX_READER_NOTES}
        placeholder={t("settings.readerNotesPlaceholder")}
        value={notes ?? ""}
        disabled={notes === null}
        onChange={(e) => {
          setNotes(e.target.value);
          pending.current = e.target.value;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, 600);
        }}
        onBlur={flush}
      />
    </div>
  );
}
