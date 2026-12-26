/** Schemes a link may use before the app will offer to open it. */
export const SAFE_LINK_SCHEMES = ["http:", "https:", "mailto:"];

/** Internal in-document page jump scheme emitted by the Rust PDF inspector. */
export const INTERNAL_GOTO_PREFIX = "pagewise-goto:";

export function parseInternalGotoPage(url: string): number | null {
  if (!url.startsWith(INTERNAL_GOTO_PREFIX)) return null;
  const n = Number.parseInt(url.slice(INTERNAL_GOTO_PREFIX.length).trim(), 10);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export function schemeOf(url: string): string | null {
  try {
    return new URL(url, "app://local").protocol;
  } catch {
    return null;
  }
}

/**
 * Is this a link the app is willing to hand to the system browser?
 *
 * Everything else — `javascript:`, `file:`, `data:` — is refused outright.
 * These URLs come from documents and from model output, neither of which is
 * trusted input.
 */
export function isSafeLink(url: string): boolean {
  const scheme = schemeOf(url);
  return !!scheme && SAFE_LINK_SCHEMES.includes(scheme);
}

/** A URL to be judged by the reader: whole (54.0; cut at 72, it hid what a link carried), but for one no dialog has room for. */
export function displayUrl(url: string, max = 500): string {
  const trimmed = url.trim();
  if (trimmed.length <= max) return trimmed;
  // The head has the scheme and host; the tail is where a long one would hide what it carries.
  const tail = Math.floor(max / 4);
  return `${trimmed.slice(0, max - tail - 1)}…${trimmed.slice(-tail)}`;
}
