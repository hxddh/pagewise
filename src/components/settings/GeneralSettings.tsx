import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { useTheme } from "../../hooks/useTheme";
import {
  AGENT_SCAN_PAGE_CHOICES,
  AUTO_INDEX_PAGE_CHOICES,
  DEFAULT_PREFERENCES,
  READING_SCALE_CHOICES,
  applyReadingScale,
  loadPreferences,
  patchPreferences,
  type AppPreferences,
  type LocaleMode,
} from "../../lib/preferences";
import { setAgentScanCap, setAutoIndexCap } from "../../document/index-queue";
import { configureOcr } from "../../lib/ocr/ocr-service";
import { AssistantSettings } from "./AssistantSettings";
import { PageTextCacheNote } from "./PageTextCacheNote";
import { PillRow } from "./PillRow";

/**
 * Everything a reader can change, in three groups.
 *
 * 18.0 collapsed the old "General" and "AI Provider" tabs into one surface:
 * appearance, how the app reads pages, and the assistant. The AI tab's
 * paragraph-long explanations are gone with it — a row is a title, a one-line
 * caption, and the control. Anything that needs an explanation the caption
 * cannot carry (address, key, headers) lives behind a connection's Edit in
 * the Models card. Which model reads scans is the Models card's Scans role
 * (44.0); reading them here or in the cloud, and the text that came of it,
 * stay in Reading.
 */
interface GeneralSettingsProps {
  /** Reading follows the assistant: a preference, set from the Reading group. */
  /** Read every page that still has no text (the whole-document scan). */
  onScanAllPages?: () => void;
  onPreferencesSaved?: () => Promise<void>;
  onReindexDoc?: () => void;
  onTestResult?: (message: string, ok: boolean) => void;
  onSaveError?: () => void;
  /** Some API key lives in memory only this session (the OS store refused it). */
  sessionOnlyKeys?: boolean;
}

/**
 * The cloud-pages row, in words (19.0; 37.0 says how many). It was four
 * numbers — 0, 20, 50, 200 — and then Off / Auto / All, where nothing said
 * what Auto was. The middle step names its page count; All is the
 * whole-document scan: it sets the widest budget and asks for confirmation
 * the way the old scan-all command did, because every page it cannot read
 * locally is a billed call.
 */
function cloudReadingLabel(step: number, pages: number, t: (key: string, vars?: Record<string, string | number>) => string) {
  if (step === 0) return t("settings.autoScanOff");
  if (step === AUTO_INDEX_PAGE_CHOICES.length - 1) return t("settings.autoScanAll");
  return t("settings.autoScanUpTo", { n: pages });
}


export function GeneralSettings({
  onScanAllPages,
  onPreferencesSaved,
  onReindexDoc,
  onTestResult,
  onSaveError,
  sessionOnlyKeys = false,
}: GeneralSettingsProps) {
  const { t, localeMode, setLocaleMode } = useI18n();
  const { theme, setTheme } = useTheme();
  const [autoIndexPages, setAutoIndexPages] = useState<number | null>(null);
  const [readingScale, setReadingScale] = useState<number | null>(null);
  const [localOcr, setLocalOcr] = useState<boolean | null>(null);

  useEffect(() => {
    const show = (p: AppPreferences) => {
      setAutoIndexPages(p.autoIndexPages);
      setLocalOcr(p.localOcr);
      setReadingScale(p.readingScale);
    };
    // A store that cannot be reached shows the defaults rather than controls that never enable.
    loadPreferences().then(show, () => show(DEFAULT_PREFERENCES));
  }, []);

  /**
   * Save a change; a write that fails says so with the settings' save-failed
   * toast (v47 review: these rejected unhandled, and the reader heard nothing).
   */
  async function save(patch: Partial<AppPreferences>): Promise<AppPreferences | null> {
    try {
      const p = await patchPreferences(patch);
      await onPreferencesSaved?.();
      return p;
    } catch {
      onSaveError?.();
      return null;
    }
  }

  async function onLocalOcr(next: boolean) {
    setLocalOcr(next);
    const p = await save({ localOcr: next });
    if (p) configureOcr({ enabled: p.localOcr });
  }

  /**
   * One control for reading pages in the cloud: how many pages of a document
   * may be read in the cloud in the background, and — at the same step — how
   * many the assistant may send while answering one question. Two settings
   * that always moved together are one.
   *
   * `All` is the whole-document scan: the standing budget and the action the
   * reader asked for are one click, and the confirmation is where the bill is
   * agreed to. The composer banner keeps its own scan-all action: that one is
   * the contextual remedy, shown when a document turns out to have unscanned
   * pages, and it is not a setting.
   */
  async function onCloudReading(next: number) {
    const step = Math.max(0, AUTO_INDEX_PAGE_CHOICES.indexOf(next as (typeof AUTO_INDEX_PAGE_CHOICES)[number]));
    const agent = AGENT_SCAN_PAGE_CHOICES[step] ?? 0;
    setAutoIndexPages(next);
    // Pushed into the queue at once — the sweep budget is read synchronously
    // when a document schedules its pages.
    setAutoIndexCap(next);
    setAgentScanCap(agent);
    if (!(await save({ autoIndexPages: next, agentScanPages: agent }))) return;
    if (next === AUTO_INDEX_PAGE_CHOICES[AUTO_INDEX_PAGE_CHOICES.length - 1]) onScanAllPages?.();
  }

  async function onReadingScale(next: number) {
    setReadingScale(next);
    applyReadingScale(next);
    await save({ readingScale: next });
  }

  return (
    <div className="settings-page">
      <h3 className="settings-page-title">{t("settings.general")}</h3>

      <section className="settings-card">
        <h4 className="settings-card-title">{t("settings.appearanceGroup")}</h4>
        <PillRow
          label={t("settings.appearance")}
          value={theme}
          options={[
            { id: "light", label: t("settings.themeLight") },
            { id: "dark", label: t("settings.themeDark") },
            { id: "system", label: t("settings.themeSystem") },
          ]}
          onChange={(id) => setTheme(id).catch(() => onSaveError?.())}
        />
        <PillRow
          label={t("settings.language")}
          value={localeMode}
          options={[
            { id: "system", label: t("settings.langSystem") },
            { id: "en", label: t("settings.langEn") },
            { id: "zh-CN", label: t("settings.langZh") },
          ]}
          onChange={(id) => setLocaleMode(id as LocaleMode).catch(() => onSaveError?.())}
        />
      </section>

      <section className="settings-card">
        <h4 className="settings-card-title">{t("settings.readingGroup")}</h4>
        <PillRow
          label={t("settings.readingScale")}
          value={String(readingScale ?? 1)}
          options={READING_SCALE_CHOICES.map((scale) => ({
            id: String(scale),
            label:
              scale < 1
                ? t("settings.readingScaleSmall")
                : scale > 1
                  ? t("settings.readingScaleLarge")
                  : t("settings.readingScaleDefault"),
          }))}
          onChange={(id) => void onReadingScale(Number(id))}
        />
        <label className="settings-row-toggle">
          <div>
            <span className="settings-row-title">{t("settings.localOcr")}</span>
            <span className="settings-row-hint">{t("settings.localOcrHint")}</span>
          </div>
          <input
            type="checkbox"
            checked={localOcr ?? true}
            disabled={localOcr === null}
            onChange={(e) => void onLocalOcr(e.target.checked)}
          />
        </label>
        <div className="settings-card-divider" />
        <PillRow
          label={t("settings.cloudReading")}
          hint={t("settings.cloudReadingHint")}
          value={String(autoIndexPages ?? "")}
          options={AUTO_INDEX_PAGE_CHOICES.map((pages, step) => ({
            id: String(pages),
            label: cloudReadingLabel(step, pages, t),
          }))}
          onChange={(id) => void onCloudReading(Number(id))}
          note={<PageTextCacheNote />}
        />
      </section>

      <AssistantSettings
        onReindexDoc={onReindexDoc}
        onTestResult={onTestResult}
        onSaveError={onSaveError}
        sessionOnlyKeys={sessionOnlyKeys}
      />
    </div>
  );
}
