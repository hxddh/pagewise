import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useI18n } from "../../i18n";
import { APP_VERSION_FALLBACK, resolveAppVersion } from "../../lib/app-version";
import { issueUrl, platformName } from "../../lib/report-issue";
import {
  canInstallInPlace,
  getRelease,
  newerRelease,
} from "../../lib/update-check";
import { LogoMark } from "../LogoMark";
import { Button } from "../ui/Button";

const GITHUB_URL = "https://github.com/hxddh/pagewise";
type UpdateState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "upToDate" }
  | { status: "available"; version: string; url: string; inPlace: boolean }
  | { status: "installing"; version: string }
  | { status: "failed" };

export function AboutSettings() {
  const { t, locale } = useI18n();
  const [appVersion, setAppVersion] = useState(APP_VERSION_FALLBACK);
  const [update, setUpdate] = useState<UpdateState>({ status: "idle" });

  useEffect(() => {
    void resolveAppVersion().then(setAppVersion);
  }, []);

  async function checkForUpdates() {
    setUpdate({ status: "checking" });
    try {
      const release = await newerRelease(appVersion);
      setUpdate(
        release
          ? {
              status: "available",
              ...release,
              inPlace: await canInstallInPlace(),
            }
          : { status: "upToDate" },
      );
    } catch {
      setUpdate({ status: "failed" });
    }
  }

  return (
    <div className="settings-page">
      <h3 className="settings-page-title">{t("settings.about")}</h3>

      <section className="settings-card">
        <div className="about-brand-row">
          <div className="about-logo">
            <LogoMark size={20} />
          </div>
          <div>
            <span className="about-brand-name">PageWise</span>
            <span className="about-brand-version">
              {t("settings.version")} {appVersion}
            </span>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-info-rows">
          <div className="settings-info-row">
            <span className="settings-info-label">
              {update.status === "upToDate"
                ? t("settings.updateUpToDate")
                : update.status === "available" ||
                    update.status === "installing"
                  ? t("settings.updateAvailable", { version: update.version })
                  : update.status === "failed"
                    ? t("settings.updateFailed")
                    : t("settings.updates")}
            </span>
            {update.status === "available" && update.inPlace ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  const release = { version: update.version, url: update.url };
                  setUpdate({ status: "installing", version: update.version });
                  // Restarts on success; on failure the release page opens and the
                  // offer stays. Work not yet saved holds the install, to try again.
                  void getRelease(release).then((outcome) =>
                    setUpdate({
                      ...release,
                      status: "available",
                      inPlace: outcome === "unsaved",
                    }),
                  );
                }}
              >
                {t("settings.updateInstall")}
              </Button>
            ) : update.status === "installing" ? (
              <Button variant="ghost" size="sm" disabled>
                {t("settings.updateInstalling")}
              </Button>
            ) : update.status === "available" ? (
              <a
                className="settings-info-link"
                href={update.url}
                onClick={(e) => {
                  e.preventDefault();
                  void openUrl(update.url);
                }}
              >
                {t("settings.updateDownload")}
              </a>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                disabled={update.status === "checking"}
                onClick={() => void checkForUpdates()}
              >
                {update.status === "checking"
                  ? t("settings.updateChecking")
                  : t("settings.checkForUpdates")}
              </Button>
            )}
          </div>
          <div className="settings-info-row">
            <span className="settings-info-label">{t("settings.github")}</span>
            <a
              className="settings-info-link"
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
            >
              GitHub
            </a>
          </div>
          <div className="settings-info-row">
            <span className="settings-info-label">
              {t("settings.reportProblem")}
            </span>
            <a
              className="settings-info-link"
              href={issueUrl({
                version: appVersion,
                platform: platformName(navigator.userAgent),
                locale,
              })}
              onClick={(e) => {
                e.preventDefault();
                void openUrl(e.currentTarget.href);
              }}
            >
              {t("settings.reportProblemAction")}
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
