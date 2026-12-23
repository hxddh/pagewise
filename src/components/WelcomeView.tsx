import { memo } from "react";
import { Settings } from "lucide-react";
import { IconDot } from "./Icon";
import { dragRegion } from "../lib/titlebar";
import { useI18n } from "../i18n";
import { LogoMark } from "./LogoMark";
import { RecentFilesList } from "./RecentFilesList";
import type { RecentFile } from "../lib/recent-files";
import { Button } from "./ui/Button";

interface WelcomeViewProps {
  recentFiles: RecentFile[];
  canUseAgent: boolean;
  hasApiKey?: boolean;
  agentToolsSupported?: boolean;
  opening?: boolean;
  onOpenFile: () => void;
  onOpenSample?: () => void;
  onOpenRecent: (path: string) => void;
  onConfigureApi: () => void;
  /** Settings, from the corner (v34): the rail that held it is gone. */
  onOpenSettings?: () => void;
  connected?: boolean;
}

function WelcomeViewInner({
  recentFiles,
  canUseAgent,
  hasApiKey = false,
  agentToolsSupported = true,
  opening,
  onOpenFile,
  onOpenSample,
  onOpenRecent,
  onConfigureApi,
  onOpenSettings,
  connected = false,
}: WelcomeViewProps) {
  const { t } = useI18n();

  return (
    <div className="welcome-view">
      {/* The window's drag strip where the title bar is overlaid, and the one way to Settings
          before a document is open — quiet, in the corner. */}
      <div className="welcome-topbar" {...dragRegion()}>
        {onOpenSettings && (
          <Button
            variant="ghost"
            size="md"
            icon
            className="welcome-settings"
            onClick={onOpenSettings}
            title={connected ? t("sidebar.settingsConnected") : t("sidebar.settingsNotConfigured")}
            aria-label={connected ? t("sidebar.settingsConnected") : t("sidebar.settingsNotConfigured")}
          >
            <Settings size={16} strokeWidth={1.75} aria-hidden />
            <IconDot connected={connected} className="welcome-settings-dot" />
          </Button>
        )}
      </div>
      <div className={`welcome-inner${recentFiles.length > 0 ? " has-recents" : ""}`}>
        <div className="welcome-brand">
          <LogoMark size={40} className="welcome-logo" />
          <h1 className="welcome-title">{recentFiles.length > 0 ? "PageWise" : t("welcome.title")}</h1>
        </div>
        {recentFiles.length === 0 && <p className="welcome-subtitle">{t(canUseAgent ? "welcome.subtitleReady" : "welcome.subtitle")}</p>}

        <RecentFilesList
          files={recentFiles}
          layout="welcome"
          limit={3}
          opening={opening}
          onOpen={onOpenRecent}
        />

        <div className="welcome-actions">
          <Button
            variant="primary"
            size="lg"
            className="welcome-open-btn"
            onClick={onOpenFile}
            disabled={opening}
          >
            {opening ? t("sidebar.opening") : t("sidebar.openDocument")}
          </Button>
          {onOpenSample && (
            <Button
              variant="secondary"
              size="lg"
              className="welcome-sample-btn"
              onClick={onOpenSample}
              disabled={opening}
            >
              {t("welcome.trySample")}
            </Button>
          )}
        </div>
        <p className="welcome-drop-hint">{t("preview.dropHintShort")}</p>

        {!canUseAgent && (
          <p className="welcome-api-hint">
            {hasApiKey && !agentToolsSupported
              ? t("welcome.toolsHint")
              : t("welcome.apiHint")}{" "}
            <Button variant="link" size="md" onClick={onConfigureApi}>
              {t("empty.configureInline")}
            </Button>
          </p>
        )}

      </div>
    </div>
  );
}

export const WelcomeView = memo(WelcomeViewInner);
