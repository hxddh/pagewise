import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Info, Keyboard, SlidersHorizontal } from "lucide-react";
import { useI18n } from "../i18n";
import { IconClose } from "./Icon";
import { GeneralSettings } from "./settings/GeneralSettings";
import { SetupAssistant } from "./settings/SetupAssistant";
import { ShortcutsSettings } from "./settings/ShortcutsSettings";
import { AboutSettings } from "./settings/AboutSettings";
import { loadPreferences, patchPreferences, type SettingsTab } from "../lib/preferences";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  onSetupDone?: () => void;
  /** True once a key is stored for the active provider — decides setup vs settings. */
  assistantConfigured: boolean;
  /** False while the stored settings are still being read. */
  settingsReady: boolean;
  onReindexDoc?: () => void;
  onPreferencesSaved?: () => Promise<void>;
  /** Reading follows the assistant: set in the Reading group (19.0). */
  /** Read every page with no text yet (the `All` end of the cloud row). */
  onScanAllPages?: () => void;
  onTestResult?: (message: string, ok: boolean) => void;
  onSaveError?: () => void;
  /** Some API key lives in memory only this session (the OS store refused it). */
  sessionOnlyKeys?: boolean;
}

const TABS = ["general", "shortcuts", "about"] as const satisfies readonly SettingsTab[];

type DrawerTab = (typeof TABS)[number];

/**
 * How the tabs are drawn (46.0). On a Mac the tabs are the window's toolbar,
 * icon over label, and the title is the tab's name, as in System Settings'
 * older apps and every Mac app's Settings window. Elsewhere they are a list
 * on the left, as Windows' Settings draws them.
 */
export function settingsTabStyle(userAgent: string): "toolbar" | "sidebar" {
  return /Macintosh/.test(userAgent) ? "toolbar" : "sidebar";
}

const TAB_ICONS: Record<DrawerTab, typeof Info> = {
  general: SlidersHorizontal,
  shortcuts: Keyboard,
  about: Info,
};

/**
 * The settings surface, and the setup page a new reader gets instead.
 *
 * 46.0 drew it as a window, not a drawer: centred over the app at a fixed
 * width, its height following the tab, the document behind left sharp (no
 * blur). It is not a second OS window: a second webview is a second copy of
 * the app's state, and settings writes the same store the main window holds
 * the lock for, and keys kept for this session only live in the main window.
 *
 * 18.0 removed the "AI Provider" tab: it was a second surface for one subject,
 * and its "Set active" footer made editing and using two different things. An
 * unconfigured app now opens on a single page that asks for one key, and a
 * configured one opens on three groups — appearance, reading, assistant.
 *
 * The unsaved-changes confirm is gone with the footer: every edit autosaves
 * (400ms debounce) and the hook flushes on unmount, so the drawer's close is
 * never a place where work is lost, and a dialog asking about it was a
 * leftover from when saving was manual.
 */
function SettingsDrawerInner({
  open,
  onClose,
  onSetupDone,
  assistantConfigured,
  settingsReady,
  onReindexDoc,
  onPreferencesSaved,
  onScanAllPages,
  onTestResult,
  onSaveError,
  sessionOnlyKeys = false,
}: SettingsDrawerProps) {
  const { t } = useI18n();
  const [tabStyle] = useState(() => settingsTabStyle(typeof navigator === "undefined" ? "" : navigator.userAgent));
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [tab, setTab] = useState<DrawerTab>("general");
  const [visited, setVisited] = useState<Set<DrawerTab>>(() => new Set(["general"]));
  /** The reader chose a tab since the drawer opened: the stored last tab no longer applies. */
  const tabPicked = useRef(false);
  /** The reader chose "something else…" on the setup page: show the full surface. */
  const [setupSkipped, setSetupSkipped] = useState(false);
  // The setup opens on the key, not on its close button (53.0).
  const setupKeyRef = useRef<HTMLInputElement>(null);
  // And the settings on their tabs (57.0): the close button is first in the window, not what it was opened for.
  const openTabRef = useRef<HTMLButtonElement>(null);
  /**
   * The setup page stays up until it says it is done: it saves the roles
   * before it shows what is left to say (a key kept for this session only, no
   * model that can see), and that save is what makes the assistant configured.
   */
  const [setupHeld, setSetupHeld] = useState(false);
  /** The full settings were shown this time: removing the last connection there does not swap the page. */
  const [settingsShown, setSettingsShown] = useState(false);
  const setupWanted = settingsReady && !assistantConfigured && !settingsShown;

  useEffect(() => {
    if (open && setupWanted) setSetupHeld(true);
  }, [open, setupWanted]);

  useEffect(() => {
    if (!open) {
      setSetupSkipped(false);
      setSetupHeld(false);
      setSettingsShown(false);
      return;
    }
    tabPicked.current = false;
    loadPreferences().then(
      (p) => {
        // The reader picked a tab while this was read: theirs stands (v47 review).
        if (tabPicked.current) return;
        const resolved = TABS.includes(p.lastSettingsTab as DrawerTab)
          ? (p.lastSettingsTab as DrawerTab)
          : "general";
        setTab(resolved);
        setVisited(new Set([resolved]));
      },
      () => {},
    );
  }, [open]);

  const requestClose = useCallback(() => {
    onClose();
  }, [onClose]);

  function selectTab(next: DrawerTab) {
    tabPicked.current = true;
    setTab(next);
    setVisited((prev) => new Set(prev).add(next));
    // Remembering the tab is a convenience: a failed write is not worth a word.
    patchPreferences({ lastSettingsTab: next }).catch(() => {});
  }

  function onTabKeyDown(e: React.KeyboardEvent, index: number) {
    let next = index;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
        next = (index + 1) % TABS.length;
        break;
      case "ArrowLeft":
      case "ArrowUp":
        next = (index - 1 + TABS.length) % TABS.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = TABS.length - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    selectTab(TABS[next]!);
    tabRefs.current[next]?.focus();
  }

  // The tab last used is read a moment after the window opens: the focus goes to it with the choice.
  useEffect(() => {
    if (tabRefs.current.some((el) => el !== null && el === document.activeElement)) openTabRef.current?.focus();
  }, [tab]);

  const needsSetup = (setupWanted || setupHeld) && !setupSkipped;

  useEffect(() => {
    if (open && settingsReady && !needsSetup) setSettingsShown(true);
  }, [open, settingsReady, needsSetup]);

  const tabLabels: Record<DrawerTab, string> = {
    general: t("settings.general"),
    shortcuts: t("settings.shortcuts"),
    about: t("settings.about"),
  };

  return (
    <Modal
      open={open}
      onClose={requestClose}
      overlayClassName="settings-root"
      className={`settings-window settings-window--${tabStyle}`}
      initialFocus={needsSetup ? setupKeyRef : openTabRef}
      ariaLabel={needsSetup ? t("settings.setupTitle") : t("settings.title")}
    >
        <header className="drawer-header">
          <h2>
            {needsSetup
              ? t("settings.setupTitle")
              : tabStyle === "toolbar"
                ? tabLabels[tab]
                : t("settings.title")}
          </h2>
          <Button
            variant="ghost" size="md" icon
            onClick={requestClose}
            aria-label={t("settings.close")}
          >
            <IconClose size={14} />
          </Button>
        </header>

        {needsSetup ? (
          <div className="settings-main">
            <div className="settings-content">
              <div className="settings-pane">
                <SetupAssistant
                  keyRef={setupKeyRef}
                  onDone={() => {
                    setSetupHeld(false);
                    onClose();
                    onSetupDone?.();
                  }}
                  onSkip={() => {
                    setSetupHeld(false);
                    setSetupSkipped(true);
                  }}
                  onSaveError={onSaveError}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="settings-layout">
            <nav className="settings-nav" role="tablist" aria-label={t("settings.title")}>
              {TABS.map((id, index) => {
                const Icon = TAB_ICONS[id];
                return (
                  // raw-button: role="tab" in a tablist — a tab is not a button and must not be styled as one
                  <button
                    key={id}
                    ref={(el) => {
                      tabRefs.current[index] = el;
                      if (el && tab === id) openTabRef.current = el;
                    }}
                    type="button"
                    role="tab"
                    id={`settings-tab-${id}`}
                    aria-selected={tab === id}
                    aria-controls={`settings-panel-${id}`}
                    tabIndex={tab === id ? 0 : -1}
                    className={`settings-nav-item ${tab === id ? "active" : ""}`}
                    onClick={() => selectTab(id)}
                    onKeyDown={(e) => onTabKeyDown(e, index)}
                  >
                    <Icon size={tabStyle === "toolbar" ? 20 : 14} strokeWidth={1.75} />
                    {tabLabels[id]}
                  </button>
                );
              })}
            </nav>

            <div className="settings-main">
              <div className="settings-content">
                {visited.has("general") && (
                  <div
                    id="settings-panel-general"
                    role="tabpanel"
                    aria-labelledby="settings-tab-general"
                    hidden={tab !== "general"}
                    className="settings-pane"
                  >
                    <GeneralSettings
                      onScanAllPages={onScanAllPages}
                      onPreferencesSaved={onPreferencesSaved}
                      onReindexDoc={onReindexDoc}
                      onTestResult={onTestResult}
                      onSaveError={onSaveError}
                      sessionOnlyKeys={sessionOnlyKeys}
                    />
                  </div>
                )}
                {visited.has("shortcuts") && (
                  <div
                    id="settings-panel-shortcuts"
                    role="tabpanel"
                    aria-labelledby="settings-tab-shortcuts"
                    hidden={tab !== "shortcuts"}
                    className="settings-pane"
                  >
                    <ShortcutsSettings />
                  </div>
                )}
                {visited.has("about") && (
                  <div
                    id="settings-panel-about"
                    role="tabpanel"
                    aria-labelledby="settings-tab-about"
                    hidden={tab !== "about"}
                    className="settings-pane"
                  >
                    <AboutSettings />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
    </Modal>
  );
}

export const SettingsDrawer = memo(SettingsDrawerInner);
