import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { isImeComposing } from "../lib/ime";
import { focusReader } from "../lib/preview-actions";
import { isOverlayOpen, isTypingTarget } from "../lib/shortcut-guards";
import { NARROW_WINDOW } from "./useResizeWidth";

const isNarrow = () => window.innerWidth < NARROW_WINDOW;
function onResize(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

/**
 * In a window too narrow for the page and the assistant side by side, the panel lies over the page (55.0), as the
 * page strip does (52.0), and goes when the page is what the reader wants: Escape, or a document just opened. What
 * else closes it is the caller's: a citation followed, a mark picked. Returns whether it lies over the page now.
 */
export function useOverlaidPanel(path: string, open: boolean, close: () => void): boolean {
  const overlaid = useSyncExternalStore(onResize, isNarrow);

  const onOpened = useEffectEvent(() => {
    if (isNarrow()) close(); // open or not: a conversation read back in a moment opens it
  });
  useEffect(() => onOpened(), [path]);

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || isImeComposing(e) || isOverlayOpen()) return;
    // Whatever lies above the panel has it first, and a field that is not the question's own.
    if (document.querySelector("[data-radix-popper-content-wrapper], .selection-actions")) return;
    if (isTypingTarget(e.target) && !(e.target as Element).closest(".composer")) return;
    e.preventDefault();
    close();
    focusReader();
  });
  useEffect(() => {
    if (!open || !overlaid) return;
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [open, overlaid]);

  return overlaid;
}
