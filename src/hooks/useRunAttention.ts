import { useEffect, useRef } from "react";
import { getCurrentWindow, ProgressBarStatus, UserAttentionType } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../lib/runtime";

/** A run at least this long that ends while PageWise is in the background asks for attention. */
export const LONG_RUN_MS = 20_000;

/**
 * What the Dock icon (macOS) or taskbar button (Windows) says about a run
 * (46.0): an indeterminate bar while the assistant works, and when a long run
 * ends while the reader is in another app, one bounce of the Dock icon or a
 * flash of the taskbar button. Nothing is shown to an app in front.
 */
export function shouldAskForAttention(startedAt: number, endedAt: number, focused: boolean): boolean {
  return !focused && endedAt - startedAt >= LONG_RUN_MS;
}

export function useRunAttention(busy: boolean): void {
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    if (busy) {
      startedAt.current = Date.now();
      void win.setProgressBar({ status: ProgressBarStatus.Indeterminate }).catch(() => {});
      return;
    }
    const began = startedAt.current;
    startedAt.current = null;
    void win.setProgressBar({ status: ProgressBarStatus.None }).catch(() => {});
    if (began === null) return;
    void win
      .isFocused()
      .then((focused) =>
        shouldAskForAttention(began, Date.now(), focused)
          ? win.requestUserAttention(UserAttentionType.Informational)
          : undefined,
      )
      .catch(() => {});
  }, [busy]);
}
