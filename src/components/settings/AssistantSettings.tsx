import { useI18n } from "../../i18n";

/**
 * PLACEHOLDER (v45 model config rework): the assistant's settings — roles,
 * connections, keys, tests — are rebuilt against `src/model/`
 * (docs/MODEL-CONFIG.md, "Settings → Models"). Props are kept so the parents
 * compile unchanged.
 */
interface AssistantSettingsProps {
  onLlmSettingsSaved?: () => void;
  onReindexDoc?: () => void;
  onApiReady?: () => void;
  onTestResult?: (message: string, ok: boolean) => void;
  onSaveError?: () => void;
  onRefreshConnection?: () => void;
  /** Some API key lives in memory only this session (the OS store refused it). */
  sessionOnlyKeys?: boolean;
}

export function AssistantSettings(_props: AssistantSettingsProps) {
  const { t } = useI18n();
  return (
    <section className="settings-card">
      <h4 className="settings-card-title">{t("settings.assistantGroup")}</h4>
      <p className="settings-row-hint">Model settings are being rebuilt.</p>
    </section>
  );
}
