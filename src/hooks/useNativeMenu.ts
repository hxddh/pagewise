import { useEffect, useLayoutEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../lib/runtime";
import { isOverlayOpen } from "../lib/shortcut-guards";
import { runPreviewAction } from "../lib/preview-actions";
import type { CommandItem } from "../lib/commands";

/** The event `src-tauri/src/app_menu.rs` emits for a custom menu item; the payload is its id. */
export const MENU_EVENT = "pagewise://menu";

/** Menu ids the viewer answers, by the action it registered (preview-actions.ts). */
const VIEWER: Record<string, Parameters<typeof runPreviewAction>[0]> = {
  "prev-page": "prevPage",
  "next-page": "nextPage",
  "zoom-in": "zoomIn",
  "zoom-out": "zoomOut",
  "fit-width": "fitWidth",
  thumbnails: "toggleThumbs",
  back: "back",
  forward: "forward",
};

export interface NativeMenuHandlers {
  commands: CommandItem[];
  openPalette: () => void;
  openLibrary: () => void;
}

/**
 * Run a menu item (v34): a palette command of the same id, a viewer action,
 * or one of the two surfaces the palette does not list. A command the palette
 * shows disabled does nothing here either. Returns whether anything ran.
 */
export function runMenuCommand(id: string, h: NativeMenuHandlers): boolean {
  if (isOverlayOpen()) return false;
  if (id === "palette") return h.openPalette(), true;
  if (id === "library") return h.openLibrary(), true;
  const viewer = VIEWER[id];
  if (viewer) return runPreviewAction(viewer);
  const command = h.commands.find((c) => c.id === id);
  if (!command || command.disabled) return false;
  void command.run();
  return true;
}

/** The native menu bar's items, bridged to the commands the app already has. */
export function useNativeMenu(handlers: NativeMenuHandlers): void {
  const ref = useRef(handlers);
  // Copied after commit, not during render (42.x: the compiler refuses that write).
  useLayoutEffect(() => {
    ref.current = handlers;
  });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void listen<string>(MENU_EVENT, (e) => void runMenuCommand(e.payload, ref.current)).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
