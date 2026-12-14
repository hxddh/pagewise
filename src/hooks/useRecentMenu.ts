import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invokeCmd } from "../lib/invoke-cmd";
import { isTauriRuntime } from "../lib/runtime";
import type { RecentFile } from "../lib/recent-files";

/** The event `src-tauri/src/app_menu.rs` emits for File ▸ Open Recent: a path, or null for Clear Menu. */
export const RECENT_EVENT = "pagewise://recent";
/** As many as the menu lists (`RECENT_MENU_MAX` in app_menu.rs). */
export const RECENT_MENU_MAX = 10;
/** When Clear Menu was last chosen. */
export const RECENT_MENU_CLEARED_KEY = "pagewise.recentMenuClearedAt";

function readClearedAt(): number {
  try {
    const raw = Number(localStorage.getItem(RECENT_MENU_CLEARED_KEY));
    return Number.isFinite(raw) ? raw : 0;
  } catch {
    return 0;
  }
}

/**
 * The files File ▸ Open Recent lists, newest first. Clear Menu empties the
 * menu and nothing else: the library keeps every file, with its page and
 * record, and a file opened again comes back to the menu.
 */
export function recentMenuEntries(files: RecentFile[], clearedAt: number): { path: string; name: string }[] {
  return files
    .filter((f) => f.openedAt > clearedAt)
    .sort((a, b) => b.openedAt - a.openedAt)
    .slice(0, RECENT_MENU_MAX)
    .map((f) => ({ path: f.path, name: f.name }));
}

/** File ▸ Open Recent in the macOS menu bar (46.0), kept to the library's list. */
export function useRecentMenu(files: RecentFile[], openPath: (path: string) => void): void {
  const [clearedAt, setClearedAt] = useState(readClearedAt);
  const entries = useMemo(() => recentMenuEntries(files, clearedAt), [files, clearedAt]);
  const key = JSON.stringify(entries);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invokeCmd("set_recent_menu", { entries: JSON.parse(key) as unknown }).catch(() => {});
  }, [key]);

  const open = useRef(openPath);
  useLayoutEffect(() => {
    open.current = openPath;
  });
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void listen<string | null>(RECENT_EVENT, (e) => {
      if (typeof e.payload === "string") {
        open.current(e.payload);
        return;
      }
      const now = Date.now();
      try {
        localStorage.setItem(RECENT_MENU_CLEARED_KEY, String(now));
      } catch {
        // Not kept past this launch; the menu is still cleared now.
      }
      setClearedAt(now);
    }).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
