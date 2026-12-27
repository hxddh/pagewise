import { useEffect, useSyncExternalStore } from "react";
import { invokeCmd } from "./invoke-cmd";
import { loadPreferences } from "./preferences";

/**
 * How a document looks in the window as it opens (54.0), for macOS to draw the next one's first page before
 * the web view has started (`src-tauri/src/first_view.rs`). Which page, and how far down it, is in recent.json.
 */
interface Layout {
  insets: [number, number, number, number];
  scrollbar: number;
  /** The conversation's panel, and the window it was that wide in. */
  panel?: [number, number];
}

/** What was last seen of it: a launch that opens nothing, or not the panel, takes nothing back (55.0). */
const LAYOUT_KEY = "pagewise.firstLayout";
let looked = false;

function lastLayout(): Layout | null {
  try {
    return JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null") as Layout | null;
  } catch {
    return null;
  }
}

/** The panel beside the pages; none when it is closed, or over them. */
function openPanel(): [number, number] | undefined {
  const scroller = document.querySelector(".pdf-scroller")?.getBoundingClientRect();
  const beside = scroller && document.querySelector(".chat-column:not(.chat-column-hidden)") ? window.innerWidth - scroller.right : 0;
  return beside > 0 ? [beside, window.innerWidth] : undefined;
}

/** Notes where the pages are once the first document of this launch is drawn, before anything is opened beside it. */
export function noteFirstLayout(): void {
  if (looked) return;
  looked = true;
  const scroller = document.querySelector<HTMLElement>(".pdf-scroller");
  const page = scroller?.querySelector<HTMLElement>(".pdf-page-slot");
  if (!scroller || !page) return;
  const box = scroller.getBoundingClientRect();
  // In the middle, as pages stand: one wider than the view is scrolled sideways.
  const middle = page.getBoundingClientRect().left + page.offsetWidth / 2;
  if (Math.abs(middle - (box.left + scroller.clientWidth / 2)) > 1) return;
  const panel = openPanel() ?? lastLayout()?.panel;
  const layout: Layout = {
    insets: [box.left, box.top, openPanel() ? 0 : window.innerWidth - box.right, window.innerHeight - box.bottom],
    scrollbar: box.width - scroller.clientWidth,
    ...(panel ? { panel } : {}),
  };
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Storage refused: the next launch is only slower.
  }
}

let pageShown = false;
const waiting = new Set<() => void>();

/** A page of a document is on screen. */
export function notePageShown(): void {
  if (pageShown) return;
  pageShown = true;
  for (const tell of waiting) tell();
}

/** Whether what lies beside the page may be built: once there is a page, or a second later when there is none (55.0). */
export function usePageShown(): boolean {
  const shown = useSyncExternalStore(subscribeShown, () => pageShown);
  useEffect(() => {
    if (shown) return;
    const late = setTimeout(notePageShown, 1000);
    return () => clearTimeout(late);
  }, [shown]);
  return shown;
}

function subscribeShown(tell: () => void): () => void {
  waiting.add(tell);
  return () => void waiting.delete(tell);
}

/** One of the app's colours as it looks on the window's own, which a translucent one is laid on. */
function solid(name: string): [number, number, number] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const c = canvas.getContext("2d")!;
  for (const layer of ["--bg-base", name]) {
    c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(layer).trim();
    c.fillRect(0, 0, 1, 1);
  }
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!];
}

/** Told as the app closes: the colours are the last ones used. Never rejects; without it the next launch is only slower. */
export async function noteFirstView(): Promise<void> {
  const root = document.documentElement;
  if (root.dataset.titlebar !== "overlay") return;
  try {
    // A toned page is not drawn as the file says; and what was noted before may no longer be so.
    const layout = lastLayout();
    const plain = layout !== null && (root.getAttribute("data-page") ?? "white") === "white";
    const panel = openPanel() ?? layout?.panel;
    const chosen = localStorage.getItem("pagewise.agentOpen");
    const view = plain && {
      ...layout,
      ...(panel ? { panel } : {}),
      ...(chosen === null ? {} : { panelOpen: chosen !== "0" }),
      ground: solid("--bg-canvas"),
      bar: solid("--bg-surface"),
      line: solid("--border-subtle"),
      dark: root.getAttribute("data-theme") === "dark",
      followsSystem: (await loadPreferences()).theme === "system",
    };
    await invokeCmd("store_write_cmd", { name: "first-view.json", contents: JSON.stringify(view || null) });
  } catch {
    // The next launch shows its page when the web view has it.
  }
}
