import type { PdfRect } from "./types";

export interface PreviewPageActions {
  prevPage: () => void;
  nextPage: () => void;
  goToPage: (page: number) => void;
  jumpToPage?: (page: number) => void;
  /** The viewer's own keys, for the native menu (v34): the same functions ⌘=, ⌘-, ⌘0, ⌘B and Alt←/→ call. */
  zoomIn?: () => void;
  zoomOut?: () => void;
  fitWidth?: () => void;
  toggleThumbs?: () => void;
  back?: () => void;
  forward?: () => void;
}

/** A viewer action by name, when a document is open; false otherwise. */
export function runPreviewAction(name: "prevPage" | "nextPage" | "zoomIn" | "zoomOut" | "fitWidth" | "toggleThumbs" | "back" | "forward"): boolean {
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
  rects: PdfRect[] | null,
  secondPage?: { page: number; rects: PdfRect[] },
) => void;
let reveal: RevealAction | null = null;

export function registerRevealAction(next: RevealAction | null): void {
  reveal = next;
}

export function previewReveal(
  page: number,
  rects: PdfRect[] | null,
  secondPage?: { page: number; rects: PdfRect[] },
): boolean {
  if (!reveal) return false;
  reveal(page, rects, secondPage);
  return true;
}
