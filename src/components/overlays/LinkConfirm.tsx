import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { answerLink, askToOpenLink, pendingLink, subscribePendingLink } from "../../lib/open-link";
import { isTauriRuntime } from "../../lib/runtime";
import { displayUrl } from "../../lib/safe-link";
import { ConfirmDialog } from "./ConfirmDialog";

/** The one question before a link from a document or an answer opens in the browser, with its address (54.0). */
export function LinkConfirm() {
  const { t } = useI18n();
  const url = useSyncExternalStore(subscribePendingLink, pendingLink);
  // A link the webview followed by itself (a middle click some webviews do not report): stopped in Rust, asked here.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const listening = listen<string>("pagewise://open-link", (e) => askToOpenLink(e.payload));
    return () => void listening.then((stop) => stop(), () => {});
  }, []);
  return (
    <ConfirmDialog
      open={url !== null}
      message={t("preview.openLinkConfirm", { url: displayUrl(url ?? "") })}
      confirmLabel={t("preview.openLinkAction")}
      onConfirm={() => {
        answerLink();
        if (url) void openUrl(url);
      }}
      onCancel={answerLink}
    />
  );
}
