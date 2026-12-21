import { useEffect } from "react";
import { invokeCmd } from "../lib/invoke-cmd";
import { isTauriRuntime } from "../lib/runtime";

/**
 * Every label the macOS menu bar takes (`LABEL_KEYS` in
 * `src-tauri/src/app_menu.rs`; a test holds the two lists together): its
 * submenus, its own items by id, and the system items.
 */
export const MENU_LABEL_KEYS = [
  "file",
  "edit",
  "view",
  "go",
  "window",
  "help-menu",
  "open-recent",
  "settings",
  "open",
  "library",
  "export",
  "print",
  "search-doc",
  "palette",
  "zoom-in",
  "zoom-out",
  "fit-width",
  "thumbnails",
  "toggle-agent",
  "record",
  "prev-page",
  "next-page",
  "back",
  "forward",
  "help",
  "recent-clear",
  "about",
  "services",
  "hide",
  "hide-others",
  "show-all",
  "quit",
  "close-window",
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "select-all",
  "fullscreen",
  "minimize",
  "maximize",
  "bring-all-to-front",
] as const;

type Translate = (key: string) => string;

/** The bar's labels in the current language. */
export function menuLabels(t: Translate): Record<string, string> {
  return Object.fromEntries(MENU_LABEL_KEYS.map((key) => [key, t(`nativeMenu.${key}`)]));
}

/**
 * The menu bar in the reader's language (v47 review: it was English only).
 * Sent when the catalog is ready and again whenever the language changes; the
 * Rust side rebuilds the bar only when the labels differ.
 */
export function useMenuLabels(t: Translate): void {
  const key = JSON.stringify(menuLabels(t));
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invokeCmd("set_menu_labels", { labels: JSON.parse(key) as unknown }).catch(() => {});
  }, [key]);
}
