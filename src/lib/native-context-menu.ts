/**
 * The webview's own right-click menu, only where it is the platform's (45.0).
 *
 * Everywhere else it is a browser's: Back, Reload, Save as, Inspect. A native
 * app shows nothing on a toolbar or a list unless it has a menu of its own
 * (the page has one, in PreviewPane). Text fields keep theirs — Cut, Copy,
 * Paste, spelling — and so does a selection, for Copy and Look Up.
 */
export function keepsWebviewMenu(target: EventTarget | null, selection: Selection | null): boolean {
  const el = target instanceof Element ? target : null;
  if (el?.closest('input, textarea, [contenteditable="true"]')) return true;
  if (!el || !selection || selection.rangeCount === 0) return false;
  // Only over the selection itself: a right-click elsewhere with text still selected is not a copy.
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    if (range.toString().trim() !== "" && range.intersectsNode(el)) return true;
  }
  return false;
}

export function installContextMenuPolicy(doc: Document = document): () => void {
  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    if (!keepsWebviewMenu(e.target, doc.getSelection())) e.preventDefault();
  };
  doc.addEventListener("contextmenu", onContextMenu);
  return () => doc.removeEventListener("contextmenu", onContextMenu);
}
