export function isApple(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

/** Primary modifier label for keyboard hints (⌘ on Apple, Ctrl+ elsewhere). */
export function modKey(): string {
  return isApple() ? "⌘" : "Ctrl+";
}

/** Shift as the platform writes it: ⇧ on Apple, Shift+ elsewhere (56.0: Windows read "Ctrl+⇧C"). */
export function shiftKey(): string {
  return isApple() ? "⇧" : "Shift+";
}

/**
 * Whether the platform's command modifier is down: ⌘ on a Mac, Ctrl elsewhere
 * (45.0). Accepting either on a Mac took the Control chords text fields use
 * there — Ctrl+K deletes to the end of the line, Ctrl+O opens a line — for
 * the app's own commands.
 */
export function isCommandKey(e: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return isApple() ? e.metaKey : e.ctrlKey;
}

export function shortcut(keys: string): string {
  const mod = modKey();
  return keys.replace(/^⌘/, mod);
}
