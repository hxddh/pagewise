import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { documentPlainText } from "../../lib/document-plain-text";
import { isOverlayOpen, isTypingTarget } from "../../lib/shortcut-guards";
import { isCommandKey } from "../../lib/shortcut-display";

/** Places with text of their own: Select All pressed there means theirs. */
const OTHER_TEXT = '.chat-column, .thumb-sidebar, [role="dialog"], [contenteditable="true"]';

/**
 * Select All, then Copy, is the whole document (57.0). Only a few pages are in the window at a time, so the
 * webview's own took a quarter of an eight-page paper, the page numbers and the ask bar with it. The pages'
 * column is selected instead, and stays so as pages come and go; what is copied is the document's own text.
 *
 * The keys and the Edit menu both end in the webview's select-all, which announces itself with a `selectstart`
 * on the body; the keys are taken here first, for a webview that finds nothing to select there.
 */
export function useWholeDocument(
  scrollerRef: RefObject<HTMLElement | null>,
  path: string,
  onCopied: (pagesWithoutText: number) => void,
): { isWhole: () => boolean; copyWhole: () => Promise<void> } {
  const whole = useRef(false);
  const copied = useEffectEvent(onCopied);

  useEffect(() => {
    let pressed = false;
    let inOther = false;
    const column = () => scrollerRef.current?.querySelector(".pdf-page-slot")?.parentElement ?? null;
    const paint = () => {
      const root = column();
      if (!root) return false;
      document.getSelection()?.selectAllChildren(root);
      return true;
    };
    // Pages mounted by a scroll join the selection.
    const pages = new MutationObserver(() => {
      if (whole.current) paint();
    });
    const take = () => {
      const root = column();
      if (!root || !paint()) return false;
      whole.current = true;
      pages.observe(root, { childList: true });
      return true;
    };
    const drop = () => {
      whole.current = false;
      pages.disconnect();
    };
    const elsewhere = () =>
      inOther || isOverlayOpen() || isTypingTarget(document.activeElement) || Boolean(document.activeElement?.closest(OTHER_TEXT));

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (whole.current && e.key === "Escape") {
        drop();
        document.getSelection()?.removeAllRanges();
        return;
      }
      if (!isCommandKey(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "a" || elsewhere()) return;
      if (take()) e.preventDefault();
    };
    const onSelectStart = (e: Event) => {
      const node = scrollerRef.current;
      if (pressed || !node || !(e.target instanceof Node) || e.target === node || !e.target.contains(node) || elsewhere()) return;
      if (take()) e.preventDefault();
    };
    const onPress = (e: PointerEvent) => {
      pressed = e.button === 0;
      inOther = e.target instanceof Element && e.target.closest(OTHER_TEXT) !== null;
      // The next press begins another selection; a right-click opens the menu of this one.
      if (pressed && e.target instanceof Node && scrollerRef.current?.contains(e.target)) drop();
    };
    // The keyboard back on the page: where the pointer was last says nothing any more.
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && scrollerRef.current?.contains(e.target)) inOther = false;
    };
    const onRelease = () => (pressed = false);
    const onSelection = () => {
      const selection = document.getSelection();
      if (whole.current && (!selection || selection.isCollapsed || selection.anchorNode !== column())) drop();
    };
    const onCopy = (e: ClipboardEvent) => {
      if (!whole.current || e.defaultPrevented || !e.clipboardData || isTypingTarget(e.target)) return;
      const { text, without } = documentPlainText(path);
      if (text) {
        e.clipboardData.setData("text/plain", text);
        e.preventDefault();
      }
      if (without > 0) copied(without);
    };

    document.addEventListener("keydown", onKey);
    document.addEventListener("selectstart", onSelectStart);
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("copy", onCopy);
    document.addEventListener("focusin", onFocus);
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("pointerup", onRelease, true);
    window.addEventListener("pointercancel", onRelease, true);
    return () => {
      drop();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("selectstart", onSelectStart);
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("pointerup", onRelease, true);
      window.removeEventListener("pointercancel", onRelease, true);
    };
  }, [scrollerRef, path]);

  return {
    isWhole: () => whole.current,
    copyWhole: async () => {
      const { text, without } = documentPlainText(path);
      await navigator.clipboard.writeText(text);
      if (without > 0) onCopied(without);
    },
  };
}
