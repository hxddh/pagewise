import { Button } from "../ui/Button";

/**
 * PLACEHOLDER (v45 model config rework): the one-screen setup — pick a
 * service, enter a key, models picked per role by capability, one test — is
 * rebuilt against `src/model/` (docs/MODEL-CONFIG.md, "Setup"). Props are kept
 * so `SettingsDrawer` compiles unchanged.
 */
interface SetupAssistantProps {
  onDone: () => void;
  onSkip: () => void;
  onSaveError?: () => void;
  onRefreshConnection?: () => void;
}

export function SetupAssistant({ onSkip }: SetupAssistantProps) {
  return (
    <div className="settings-page">
      <p className="settings-row-hint">Model setup is being rebuilt.</p>
      <Button variant="ghost" size="md" onClick={onSkip}>
        Settings
      </Button>
    </div>
  );
}
