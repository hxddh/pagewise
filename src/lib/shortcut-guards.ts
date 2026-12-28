import { isImeComposing } from "./ime";
import { isOverlayOpen as overlayIsOpen } from "./overlay-state";
import { isCommandKey } from "./shortcut-display";

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

const APP_CHORDS = new Set(["=", "+", "-", "_", "0", "9", "b", "[", "]"]);

/**
 * A key pressed in the question's own box, over the page or in the panel, that means nothing to its text (56.0):
 * zoom, the page's turns and the page strip did nothing while the caret was there. What edits text, or moves in it,
 * stays the box's: undo, Home and End, the arrows, a Mac's Ctrl+B, and a page key when the draft itself scrolls.
 */
export function passesAskBox(e: KeyboardEvent): boolean {
  const box = e.target;
  if (!(box instanceof HTMLTextAreaElement) || !box.closest(".composer, .margin-ask-bar")) return false;
  if (e.altKey || isImeComposing(e)) return false;
  if (isCommandKey(e)) return APP_CHORDS.has(e.key.toLowerCase());
  if (e.metaKey || e.ctrlKey || e.shiftKey) return false;
  return (e.key === "PageUp" || e.key === "PageDown") && box.scrollHeight <= box.clientHeight;
}

export function isOverlayOpen(): boolean {
  return overlayIsOpen();
}
