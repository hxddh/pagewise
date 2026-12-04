import { clearSectionMaps } from "../../lib/section-map-store";
import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { clearIndexCache, getIndexCacheStats, type IndexCacheStats } from "../../lib/index-store";
import { clearOcrCache, getOcrCacheStats } from "../../lib/ocr/ocr-store";
import { Button } from "../ui/Button";

/**
 * The text read from pages, and the one action that clears it (37.0: in the
 * Reading group, beside the controls that fill it; it had sat behind the
 * assistant's Advanced disclosure, with a connection it has nothing to do with).
 */
export function PageTextCacheRow() {
  const { t } = useI18n();
  const [cacheStats, setCacheStats] = useState<IndexCacheStats | null>(null);
  const [ocrStats, setOcrStats] = useState<{ bytes: number; docs: number } | null>(null);
  const [clearingCache, setClearingCache] = useState(false);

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
    return () => {
      alive = false;
    };
  }, []);

  /** Both stores of text read from pages — by OCR and by the cloud — cleared together. */
  async function onClearCache() {
    setClearingCache(true);
    try {
      await Promise.all([clearIndexCache(), clearOcrCache(), clearSectionMaps()]);
      setCacheStats({ docs: 0, pages: 0, chars: 0 });
      setOcrStats({ bytes: 0, docs: 0 });
    } finally {
      setClearingCache(false);
    }
  }

  return (
    <div className="settings-row">
      <div>
        <span className="settings-row-title">{t("settings.readPagesCache")}</span>
        <span className="settings-row-hint">
          {cacheStats === null || ocrStats === null
            ? t("settings.scanCacheLoading")
            : cacheStats.pages === 0 && ocrStats.docs === 0
              ? t("settings.scanCacheEmpty")
              : t("settings.readPagesCacheStats", {
                  docs: Math.max(cacheStats.docs, ocrStats.docs),
                  size: formatChars(cacheStats.chars + ocrStats.bytes),
                })}
        </span>
      </div>
      <Button
        variant="ghost" size="md"
        disabled={clearingCache || !cacheStats || !ocrStats || (cacheStats.pages === 0 && ocrStats.docs === 0)}
        onClick={() => void onClearCache()}
      >
        {clearingCache ? t("settings.scanCacheClearing") : t("settings.scanCacheClear")}
      </Button>
    </div>
  );
}

/** Approximate on-disk footprint; stored text is UTF-16 in memory, ~1 byte/char as JSON ASCII. */
function formatChars(chars: number): string {
  const kb = chars / 1024;
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}
