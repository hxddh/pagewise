import type { QuoteRect } from "./types";

export interface PreviewPageActions {
  prevPage: () => void;
  nextPage: () => void;
  goToPage: (page: number) => void;
  jumpToPage?: (page: number) => void;
  /** Give the reading surface the keyboard back (v34), without scrolling it. */
  focus?: () => void;
  /** The viewer's own keys, for the native menu (v34): the same functions ⌘=, ⌘-, ⌘0, ⌘B and Alt←/→ call. */
  zoomIn?: () => void;
  zoomOut?: () => void;
  fitWidth?: () => void;
  /** The whole page in view (45.0): the assistant's `show` can ask for it. */
  fitPage?: () => void;
  toggleThumbs?: () => void;
  /** Region mode on or off (39.0): the palette's "Select a region". */
  toggleRegion?: () => void;
  back?: () => void;
  forward?: () => void;
}

/**
 * After a jump the reader asked for — a citation, an outline entry — the page
 * takes the keyboard back (v34), so Space and the arrows read on from there
 * instead of pressing the chip or the entry again.
 */
export function focusReader(): void {
  actions?.focus?.();
}

/** A viewer action by name, when a document is open; false otherwise. */
export function runPreviewAction(
  name: "prevPage" | "nextPage" | "zoomIn" | "zoomOut" | "fitWidth" | "toggleThumbs" | "toggleRegion" | "back" | "forward",
): boolean {
  const fn = actions?.[name];
  if (!fn) return false;
  fn();
  return true;
}

let actions: PreviewPageActions | null = null;

export function registerPreviewActions(next: PreviewPageActions | null): void {
  actions = next;
}

export function previewPrevPage(): void {
  actions?.prevPage();
}

export function previewNextPage(): void {
  actions?.nextPage();
}

export function previewJumpToPage(page: number): boolean {
  if (!actions?.jumpToPage) return false;
  actions.jumpToPage(page);
  return true;
}

/**
 * Show the reader a page, with words lit on it (v33): the assistant's `show`
 * tool reaches the view the same way a citation chip does. Registered by the
 * app shell; false when no view is up to show anything.
 */
type RevealAction = (
  page: number,
  rects: QuoteRect[] | null,
  secondPage?: { page: number; rects: QuoteRect[] },
  /** The mark these words were given (56.0): when it goes, the light goes with it. */
  markId?: string,
) => void;
let reveal: RevealAction | null = null;

export function registerRevealAction(next: RevealAction | null): void {
  reveal = next;
}

export function previewReveal(
  page: number,
  rects: QuoteRect[] | null,
  secondPage?: { page: number; rects: QuoteRect[] },
  markId?: string,
): boolean {
  if (!reveal) return false;
  reveal(page, rects, secondPage, markId);
  return true;
}

/**
 * Open the page sidebar on a tab (45.0): the assistant's `show` opens the
 * outline or the pages the way the reader's toolbar does. Registered by the
 * preview; false when no document is open.
 */
export type SidebarPanel = "pages" | "outline";
let openSidebar: ((tab: SidebarPanel) => void) | null = null;

export function registerSidebarAction(next: ((tab: SidebarPanel) => void) | null): void {
  openSidebar = next;
}

export function previewOpenSidebar(tab: SidebarPanel): boolean {
  if (!openSidebar) return false;
  openSidebar(tab);
  return true;
}

/** Change the zoom as the reader's keys do (45.0); false when no document is open. */
export function previewZoom(zoom: "fit-width" | "fit-page" | "in" | "out"): boolean {
  const fn =
    zoom === "fit-width" ? actions?.fitWidth : zoom === "fit-page" ? actions?.fitPage : zoom === "in" ? actions?.zoomIn : actions?.zoomOut;
  if (!fn) return false;
  fn();
  return true;
}
