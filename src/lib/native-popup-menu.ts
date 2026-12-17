import { isTauriRuntime } from "./runtime";

export interface PopupMenuItem {
  id: string;
  label: string;
  /** The key that does the same, shown by the menu (`CmdOrCtrl+C`): a hint, as the app handles the key itself. */
  accelerator?: string;
  run: () => void;
}

/** How long a closed menu is kept, so a click's action still reaches it (the popup's promise can settle first). */
const RELEASE_AFTER_MS = 5_000;

/**
 * A right-click menu drawn by the system (47.0): `NSMenu` on macOS, the
 * Windows and GTK menus elsewhere — its look, keyboard handling, accessibility
 * and placement at the screen's edge are the platform's, which the webview menu
 * it replaces (`CanvasContextMenu`, v34) imitated. Shown at `at`, in the
 * window's CSS pixels; `false` when there is no native shell (the browser
 * harness) or no item to show.
 */
export async function popupMenu(items: readonly PopupMenuItem[], at: { x: number; y: number }): Promise<boolean> {
  if (items.length === 0 || !isTauriRuntime()) return false;
  const [{ Menu, MenuItem }, { LogicalPosition }] = await Promise.all([
    import("@tauri-apps/api/menu"),
    import("@tauri-apps/api/dpi"),
  ]);
  const entries = await Promise.all(
    items.map((item) =>
      MenuItem.new({
        id: item.id,
        text: item.label,
        ...(item.accelerator ? { accelerator: item.accelerator } : {}),
        action: () => item.run(),
      }),
    ),
  );
  const menu = await Menu.new({ items: entries });
  try {
    await menu.popup(new LogicalPosition(at.x, at.y));
  } finally {
    setTimeout(() => {
      void menu.close().catch(() => {});
      for (const entry of entries) void entry.close().catch(() => {});
    }, RELEASE_AFTER_MS);
  }
  return true;
}
