import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { Button } from "../../components/ui/Button";
import {
  cancelReading,
  readingProgress,
  subscribeReadingProgress,
} from "../../document/index-queue";

/**
 * What this document is being read as, and the way to stop it (19.0).
 *
 * A scan used to be read in silence: pages appeared with text and nothing said
 * how many were coming, which is indistinguishable from an app that has
 * stopped. The line is quiet on purpose — a page number and a total, in the
 * corner of the chrome, where the reader's eye already goes for the index
 * badge — and Cancel stops the rest of the pass without throwing away the page
 * being recognised.
 *
 * A pass that stops with pages unread keeps the line instead of vanishing
 * (20.0): whether the reader cancelled it or it ran into the sweep's page cap,
 * it says how many pages were read and how many wait to be read on demand.
 * There is nothing left to cancel then; since 22.0 there is the way on — the
 * same "Read pages with no text" the palette offers, with its confirmation of
 * how many pages and what they cost. A reader who opened a 300-page scan and
 * met the 50-page sweep cap was told the rest waited "on demand" and shown no
 * way to make the demand.
 *
 * It draws nothing at all when nothing is being read and the last sweep read
 * everything it had to, which is most of the time.
 */
export function ReadingLine({ path, onReadRest }: { path: string; onReadRest?: () => void }) {
  const { t } = useI18n();
  const [progress, setProgress] = useState(() => readingProgress(path));

  useEffect(() => {
    setProgress(readingProgress(path));
    return subscribeReadingProgress(() => setProgress(readingProgress(path)));
  }, [path]);

  if (!progress) return null;

  if (progress.state === "stopped") {
    return (
      <div className="float float-small preview-reading-line">
        <span className="preview-reading-text">
          {t("preview.readingStopped", {
            read: progress.read,
            total: progress.total,
            count: progress.left,
          })}
        </span>
        {onReadRest && (
          <Button variant="ghost" size="sm" className="preview-reading-cancel" onClick={onReadRest}>
            {t("preview.scanAllAction")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="float float-small preview-reading-line">
      <span className="preview-reading-text">
        {t("preview.readingPageOf", { page: progress.page, done: progress.done, count: progress.total })}
      </span>
      <Button
        variant="ghost"
        size="sm"
        className="preview-reading-cancel"
        title={t("preview.stopReading")}
        aria-label={t("preview.stopReading")}
        onClick={() => cancelReading(path)}
      >
        {t("common.cancel")}
      </Button>
    </div>
  );
}
