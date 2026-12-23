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
 * On Linux the GTK popup does not block: `popup()` settles as the menu
 * appears, and the menu stays open for as long as the reader leaves it. Its
 * items are kept until one is chosen, the next menu opens, or this long
 * (47.1.0) — releasing them on the 5-second timer made a choice made later do
 * nothing.
 */
const LINUX_RELEASE_AFTER_MS = 10 * 60_000;

/**
 * Each popup's native item ids are its own. Tauri routes an item's action by
 * its id and drops that route when the item is released, so a second menu
 * opened within `RELEASE_AFTER_MS` that reused the first one's ids had its
 * actions unregistered by the first menu's delayed release, and did nothing.
 */
let popupSeq = 0;

/** Releases the last menu shown, if it is still held. */
let releaseLast: (() => void) | null = null;

function isLinux(): boolean {
  return typeof navigator !== "undefined" && /Linux/.test(navigator.platform || navigator.userAgent) && !/Android/.test(navigator.userAgent);
}

/** Closes the native resources, once; later calls do nothing. */
function releaser(resources: ReadonlyArray<{ close(): Promise<void> }>): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const r of resources) void r.close().catch(() => {});
  };
}

/**
 * A right-click menu drawn by the system (47.0): `NSMenu` on macOS, the
 * Windows and GTK menus elsewhere — its look, keyboard handling, accessibility
 * and placement at the screen's edge are the platform's, which the webview menu
 * it replaces (`CanvasContextMenu`, v34) imitated. Shown at `at`, in the
 * window's CSS pixels; `false` when there is no native shell (the browser
 * harness), no item to show, or the system menu could not be built or shown —
 * the caller then shows `PopupMenuFallback`, so a right-click it took from
 * the webview never ends in no menu (47.1.0). Never rejects.
 */
export async function popupMenu(items: readonly PopupMenuItem[], at: { x: number; y: number }): Promise<boolean> {
  if (items.length === 0 || !isTauriRuntime()) return false;
  // The last menu closed when this one was asked for: a GTK menu is dismissed by the click that opens the next.
  releaseLast?.();
  releaseLast = null;
  const held: Array<{ close(): Promise<void> }> = [];
  const release = releaser(held);
  let shown = false;
  try {
    const [{ Menu, MenuItem }, { LogicalPosition }] = await Promise.all([
      import("@tauri-apps/api/menu"),
      import("@tauri-apps/api/dpi"),
    ]);
    const seq = (popupSeq += 1);
    const created = await Promise.allSettled(
      items.map((item) =>
        MenuItem.new({
          id: `${item.id}#${seq}`,
          text: item.label,
          ...(item.accelerator ? { accelerator: item.accelerator } : {}),
          action: () => {
            item.run();
            // Chosen: the menu has closed. Released after the action's own turn.
            setTimeout(release, 0);
          },
        }),
      ),
    );
    const entries = created.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    held.push(...entries);
    const failed = created.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw failed.reason;
    const menu = await Menu.new({ items: entries });
    held.unshift(menu);
    await menu.popup(new LogicalPosition(at.x, at.y));
    shown = true;
  } catch {
    // Not shown: nothing of it is kept, and the caller shows its own menu.
  } finally {
    if (!shown) release();
    else {
      releaseLast = release;
      setTimeout(release, isLinux() ? LINUX_RELEASE_AFTER_MS : RELEASE_AFTER_MS);
    }
  }
  return shown;
}
