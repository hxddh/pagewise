import { clearSectionMaps, getSectionMapCount } from "../../lib/section-map-store";
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { clearIndexCache, getIndexCacheStats, type IndexCacheStats } from "../../lib/index-store";
import { clearOcrCache, getOcrCacheStats } from "../../lib/ocr/ocr-store";
import { Button } from "../ui/Button";

/**
 * The text read from pages, and the one action that clears it (37.0: in the
 * Reading group, beside the controls that fill it; it had sat behind the
 * assistant's Advanced disclosure, with a connection it has nothing to do with).
 *
 * 47.0: a note under "Reading pages" rather than a row of its own. What it
 * reports is what that setting (and local OCR) fills, and a title, a hint and a
 * button of its own made it read as a fourth reading setting.
 */
export function PageTextCacheNote() {
  const { t } = useI18n();
  const [cacheStats, setCacheStats] = useState<IndexCacheStats | null>(null);
  const [ocrStats, setOcrStats] = useState<{ bytes: number; docs: number } | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  // Section maps (38.0) are kept for text-layer PDFs too, where the other two stores stay empty.
  const [mapCount, setMapCount] = useState(0);

  useEffect(() => {
    let alive = true;
    // Stats are best-effort: a failed read leaves the row on its placeholder
    // rather than breaking the settings page.
    getIndexCacheStats()
      .then((stats) => {
        if (alive) setCacheStats(stats);
      })
      .catch(() => {});
    void getOcrCacheStats().then((stats) => {
      if (alive) setOcrStats(stats);
    });
    void getSectionMapCount().then((n) => {
      if (alive) setMapCount(n);
    });
    return () => {
      alive = false;
    };
  }, []);

  /** Both stores of text read from pages — by OCR and by the cloud — cleared together. */
  async function onClearCache() {
    setClearingCache(true);
    // `.finally`, not `try … finally`, which the compiler cannot lower (47.0).
    await Promise.all([clearIndexCache(), clearOcrCache(), clearSectionMaps()])
      .then(() => {
        setCacheStats({ docs: 0, pages: 0, chars: 0 });
        setOcrStats({ bytes: 0, docs: 0 });
        setMapCount(0);
      })
      .finally(() => setClearingCache(false));
  }

  const empty = cacheStats !== null && ocrStats !== null && cacheStats.pages === 0 && ocrStats.docs === 0 && mapCount === 0;
  return (
    <span className="settings-row-hint settings-cache-note">
      {cacheStats === null || ocrStats === null
        ? t("settings.scanCacheLoading")
        : empty
          ? t("settings.scanCacheEmpty")
          : t("settings.readPagesCacheStats", {
              docs: Math.max(cacheStats.docs, ocrStats.docs, mapCount),
              size: formatChars(cacheStats.chars + ocrStats.bytes),
            })}
      {!empty && cacheStats !== null && ocrStats !== null && (
        <Button variant="ghost" size="sm" disabled={clearingCache} onClick={() => void onClearCache()}>
          {clearingCache ? t("settings.scanCacheClearing") : t("settings.scanCacheClear")}
        </Button>
      )}
    </span>
  );
}

/** Approximate on-disk footprint; stored text is UTF-16 in memory, ~1 byte/char as JSON ASCII. */
function formatChars(chars: number): string {
  const kb = chars / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}
