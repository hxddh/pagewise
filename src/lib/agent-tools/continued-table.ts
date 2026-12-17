/**
 * A table that runs over a page break (47.0). The extractor writes each page's
 * part of it as its own Markdown table, and the second part has no header: its
 * rows arrive as numbers under no columns, and a model reading only that page
 * cannot tell which figure is which year. When a page opens on header-less rows
 * and the page before it ends inside a table with as many columns, `read`
 * gives the page that table's header — the header only, a line or two, so a
 * read of the second page does not pay for the first.
 */

const SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*(?::?-{3,}:?\s*\|?)?\s*$/;
/** Running heads and page numbers between a table and the page edge: short lines, at most this many. */
const MAX_EDGE_LINES = 2;
const MAX_EDGE_LINE_CHARS = 80;

function isRow(line: string): boolean {
  const t = line.trim();
  return t.startsWith("|") && t.length > 1;
}

function cellCount(row: string): number {
  return row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).filter((l) => l.trim().length > 0);
}

/** The table the page ends inside: its header row and separator, and its column count. */
export function trailingTableHeader(text: string): { header: string; columns: number } | null {
  const all = lines(text);
  let end = all.length - 1;
  for (let skipped = 0; end >= 0 && !isRow(all[end]!) && skipped < MAX_EDGE_LINES; end -= 1, skipped += 1) {
    if (all[end]!.length > MAX_EDGE_LINE_CHARS) return null;
  }
  if (end < 0 || !isRow(all[end]!)) return null;
  // Walk up the table's rows to its separator; the line above it is the header.
  for (let i = end; i >= 1 && isRow(all[i]!); i -= 1) {
    if (SEP_RE.test(all[i]!) && isRow(all[i - 1]!) && !SEP_RE.test(all[i - 1]!)) {
      const header = all[i - 1]!.trim();
      return { header: `${header}\n${all[i]!.trim()}`, columns: cellCount(header) };
    }
  }
  return null;
}

/** The column count of the rows a page opens on, when they have no header of their own; else null. */
export function headerlessOpeningColumns(text: string): number | null {
  const all = lines(text);
  let start = 0;
  for (let skipped = 0; start < all.length && !isRow(all[start]!) && skipped < MAX_EDGE_LINES; start += 1, skipped += 1) {
    if (all[start]!.length > MAX_EDGE_LINE_CHARS) return null;
  }
  const first = all[start];
  if (first === undefined || !isRow(first) || SEP_RE.test(first)) return null;
  // A header of its own: the next line is a separator.
  const second = all[start + 1];
  if (second !== undefined && SEP_RE.test(second)) return null;
  return cellCount(first);
}

/** The header to give a page whose opening rows continue the previous page's table, or null. */
export function continuedTableHeader(previousPageText: string, pageText: string): string | null {
  const columns = headerlessOpeningColumns(pageText);
  if (columns === null) return null;
  const prev = trailingTableHeader(previousPageText);
  return prev && prev.columns === columns ? prev.header : null;
}
