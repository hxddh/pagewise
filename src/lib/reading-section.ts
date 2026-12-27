/**
 * The section the reader is in (55.0): one value for the header, the outline and the suggestions, which each worked
 * it out from the page number. The page's view says it (`useReadingSection`), and only when it changes.
 */
import type { DocHeading } from "./types";

let current: { path: string; heading: DocHeading | null } | null = null;
const listeners = new Set<() => void>();

/** Null before the first heading; undefined while no view of the document has said. */
export function readingSection(path: string): DocHeading | null | undefined {
  return current?.path === path ? current.heading : undefined;
}

export function setReadingSection(path: string, heading: DocHeading | null): void {
  if (current?.path === path && current.heading === heading) return;
  current = { path, heading };
  for (const listener of listeners) listener();
}

export function subscribeReadingSection(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
