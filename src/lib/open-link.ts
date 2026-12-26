/**
 * A web link from a document or an answer, waiting for the reader to say whether to open it (54.0).
 *
 * Both are written by someone else: a PDF can tell the model to put the document's own words into an address, and
 * one click on it would have sent them. `LinkConfirm` shows the whole address first.
 */
import { isSafeLink } from "./safe-link";

let pending: string | null = null;
const listeners = new Set<() => void>();

function set(url: string | null): void {
  pending = url;
  for (const listener of listeners) listener();
}

/** Ask to open `url`; an address the app would not open is ignored. */
export function askToOpenLink(url: string): void {
  if (!isSafeLink(url)) return;
  // As a browser reads it: a host in look-alike letters shows its real name.
  set(new URL(url).href);
}

export const pendingLink = (): string | null => pending;
export const answerLink = (): void => set(null);

export function subscribePendingLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
