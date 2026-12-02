import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "./runtime";

/**
 * The macOS title bar, folded into the app's own header (v34).
 *
 * `lib.rs` gives the main window an overlay title bar on macOS: no title strip,
 * the traffic lights drawn over the top-left corner of the webview. The page
 * then has two jobs the strip used to do — keep its own controls clear of the
 * lights, and let the reader drag the window by its header. Both are keyed on
 * `data-titlebar="overlay"` on the root, set here and nowhere else, so Linux,
 * Windows and the browser harness lay out exactly as before.
 *
 * Full screen hides the lights, so the inset is dropped there
 * (`data-fullscreen`); Zen hides the header, so it has no inset to keep.
 */
export function hasOverlayTitlebar(): boolean {
  return isTauriRuntime() && typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent);
}

/** Props that make an element a window drag handle where the title bar is overlaid. */
export function dragRegion(): { "data-tauri-drag-region"?: "" } {
  return hasOverlayTitlebar() ? { "data-tauri-drag-region": "" } : {};
}

export async function initTitlebar(): Promise<void> {
  if (!hasOverlayTitlebar()) return;
  const root = document.documentElement;
  root.dataset.titlebar = "overlay";
  const win = getCurrentWindow();
  const sync = async () => {
    try {
      if (await win.isFullscreen()) root.dataset.fullscreen = "";
      else delete root.dataset.fullscreen;
    } catch {
      // Not permitted or not supported: the inset stays, which is the safe side.
    }
  };
  await sync();
  try {
    await win.onResized(() => void sync());
  } catch {
    // As above.
  }
}

/**
 * The window title follows the open document (v34): with the title strip
 * gone it is not drawn, but it is what the Window menu, Mission Control and
 * the Dock list.
 */
export function syncWindowTitle(docName: string | null): void {
  if (!isTauriRuntime()) return;
  void getCurrentWindow()
    .setTitle(docName ? `${docName} — PageWise` : "PageWise")
    .catch(() => {});
}
