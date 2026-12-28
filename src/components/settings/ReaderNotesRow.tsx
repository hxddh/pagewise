import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { onTakeTyped } from "../../lib/exit-flush";
import { loadReaderNotes, MAX_READER_NOTES, saveReaderNotes } from "../../lib/reader-notes";
import { TextArea } from "../ui/Field";

/**
 * What the reader tells the assistant about themselves (45.0), kept across
 * documents. Saved as it is written (after a pause) and when the field is
 * left; only the reader writes here — see `reader-notes.ts`.
 */
export function ReaderNotesRow({ onSaveError }: { onSaveError?: () => void } = {}) {
  const { t } = useI18n();
  const id = useId();
  const [notes, setNotes] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);
  // Which save is the newest: a failed older save must not bring back its text
  // over a newer edit that is pending or already saved.
  const saveSeq = useRef(0);
  // Read when a save fails, which can be after the row has gone (the save on
  // unmount); copied after commit, not during render, for the compiler.
  const onSaveErrorRef = useRef(onSaveError);
  useEffect(() => {
    onSaveErrorRef.current = onSaveError;
  });

  /**
   * Save, and say so when it fails (v47 review: it failed silently). The text
   * stays pending, so leaving the field or typing again tries once more.
   */
  const save = (text: string) => {
    const seq = ++saveSeq.current;
    return saveReaderNotes(text).catch(() => {
      if (seq === saveSeq.current) pending.current ??= text;
      onSaveErrorRef.current?.();
    });
  };

  useEffect(() => {
    let alive = true;
    void loadReaderNotes().then((n) => {
      if (alive) setNotes(n);
    });
    return () => {
      alive = false;
      window.clearTimeout(timer.current);
      if (pending.current !== null) void save(pending.current);
    };
  }, []);

  const flush = async () => {
    window.clearTimeout(timer.current);
    if (pending.current === null) return;
    const text = pending.current;
    pending.current = null;
    await save(text);
  };
  const flushRef = useRef(flush);
  useEffect(() => {
    flushRef.current = flush;
  });
  useEffect(() => onTakeTyped(() => flushRef.current()), []);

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
          timer.current = window.setTimeout(() => void flush(), 600);
        }}
        onBlur={() => void flush()}
      />
    </div>
  );
}
