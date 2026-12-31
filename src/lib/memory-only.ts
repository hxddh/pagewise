/**
 * Documents nothing read from may be written to disk: encrypted PDFs, whose text is on it only as cipher (43).
 * Rust holds its own index and OCR cache to that; what the web view writes as plain store files asks here (59.0).
 * Set at every opening, and not dropped at closing: a page still being read then is written later.
 */
const paths = new Set<string>();

export function setMemoryOnly(path: string, on: boolean): void {
  if (on) paths.add(path);
  else paths.delete(path);
}

export const memoryOnly = (path: string): boolean => paths.has(path);
