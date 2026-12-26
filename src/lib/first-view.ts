import { invokeCmd } from "./invoke-cmd";
import { loadPreferences } from "./preferences";

/**
 * How a document looks in the window as it opens (54.0), for macOS to draw the next one's first page before
 * the web view has started (`src-tauri/src/first_view.rs`). Which page, and how far down it, is in recent.json.
 */
let insets: [number, number, number, number] | null = null;
let scrollbar = 0;
let looked = false;

/** Notes where the pages are once the first document of this launch is drawn, before anything is opened beside it. */
export function noteFirstLayout(): void {
  if (looked) return;
  looked = true;
  const scroller = document.querySelector<HTMLElement>(".pdf-scroller");
  const page = scroller?.querySelector<HTMLElement>(".pdf-page-slot");
  if (!scroller || !page) return;
  const box = scroller.getBoundingClientRect();
  // Fitted to the width, as a document opens: another zoom is not one to repeat.
  const middle = page.getBoundingClientRect().left + page.offsetWidth / 2;
  if (Math.abs(middle - (box.left + scroller.clientWidth / 2)) > 1) return;
  insets = [box.left, box.top, window.innerWidth - box.right, window.innerHeight - box.bottom];
  scrollbar = box.width - scroller.clientWidth;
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
    const plain = insets !== null && (root.getAttribute("data-page") ?? "white") === "white";
    const view = plain && {
      insets,
      scrollbar,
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
