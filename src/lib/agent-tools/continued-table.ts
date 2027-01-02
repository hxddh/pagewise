/**
 * A table that runs over a page break (47.0). The extractor writes each page's
 * part of it as its own Markdown table, and the second part has no header: its
 * rows arrive as numbers under no columns, and a model reading only that page
 * cannot tell which figure is which year. When a page opens on header-less rows
 * and the page before it ends inside a table with as many columns, `read`
 * gives the page that table's header — the header only, a line or two, so a
 * read of the second page does not pay for the first.
 *
 * 47.1.0: a table over three or more pages takes the header from the first
 * page that has one, past middle pages that are nothing but its rows. And
 * pdf-inspector (`tables/format.rs` `table_to_markdown`, also
 * `tables/structured.rs` with no header cells) always writes `|---|` after a
 * fragment's first row, so on real output the continuation's "header" is a
 * row of figures: a first row that reads as data (see `isDataRow`) under a
 * separator counts as header-less too. A first row of words or years stays a
 * header of its own.
 */

/** Two dashes or more, with or without colons: as `knowledge-graph.ts` reads a separator. */
const SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*\|?)?\s*$/;
/** Pages to look back across for the header of a table that runs on. */
const MAX_PAGES_BACK = 8;
/** Running heads and page numbers between a table and the page edge: short lines, at most this many. */
const MAX_EDGE_LINES = 2;
const MAX_EDGE_LINE_CHARS = 80;
/** A note under a table, or where it is from, however long (62.0). */
const NOTE_RE = /^\s*(?:[*†‡§¹²³]|\(\d{1,2}\)|\[\d{1,2}\]|(?:notes?|sources?)\b|(?:附?注|说明|备注|(?:资料|数据)?来源)\s*[:：\d])/i;
/** A table named on the line over it is one of its own. */
const CAPTION_RE = /^\W*(?:table|schedule|exhibit|[附图]?表)\s*[\d一二三四五六七八九十A-Z]/i;
const isLongEdge = (line: string, atEnd = false) => line.length > MAX_EDGE_LINE_CHARS && !(atEnd && NOTE_RE.test(line));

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

function cells(row: string): string[] {
  return row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

/** An amount, count or ratio — not a bare year, which is a column label as often as a value. */
const FIGURE_RE = /^[(\-−+]?\s*(?:[$€£¥]|US\$|RMB|USD)?\s*\d[\d,]*(?:\.\d+)?\s*%?\s*\)?$/;
/** A figure there is none of. */
const NO_FIGURE_RE = /^(?:n\/?a|nil|[-–—]+|不适用)$/i;
const YEAR_RE = /^(?:19|20)\d{2}$/;

/**
 * A row of data, not of column labels: some cell is a figure ("9,835", "(12.5)",
 * "4%", "1") that is not a bare year. "| Item | 2023 | 2024 |" is a header;
 * "| East | 77 | 81 |" is data. So is not "| Customer | 30 | 60 | 90 |" (days
 * overdue): bare whole numbers stepping evenly up from the step itself are
 * labels (v47.1 review P2-7).
 */
function isDataRow(row: string): boolean {
  const figures = cells(row).filter((c) => FIGURE_RE.test(c) && !YEAR_RE.test(c));
  return (figures.length > 0 && !isScale(figures)) || cells(row).some((c) => NO_FIGURE_RE.test(c));
}

function isScale(figures: readonly string[]): boolean {
  if (figures.length < 3 || !figures.every((c) => /^\d{1,4}$/.test(c))) return false;
  const step = Number(figures[0]);
  return step > 0 && figures.every((c, k) => Number(c) === step * (k + 1));
}

/** The page's lines without up to `MAX_EDGE_LINES` short running heads or folios at either edge; null if one is long. */
function tableLines(text: string): string[] | null {
  const all = lines(text);
  let start = 0;
  for (let skipped = 0; start < all.length && !isRow(all[start]!) && skipped < MAX_EDGE_LINES; start += 1, skipped += 1) {
    if (isLongEdge(all[start]!)) return null;
  }
  let end = all.length - 1;
  for (let skipped = 0; end >= start && !isRow(all[end]!) && skipped < MAX_EDGE_LINES; end -= 1, skipped += 1) {
    if (isLongEdge(all[end]!, true)) return null;
  }
  return all.slice(start, end + 1);
}

/**
 * A page that is all rows of a table begun earlier: every line between its
 * edges a row of `columns` cells, with no header — none at all, or only the
 * extractor's separator under a first row of data.
 */
function isWholeContinuation(text: string, columns: number): boolean {
  const body = tableLines(text);
  if (!body || body.length === 0) return false;
  for (let i = 0; i < body.length; i += 1) {
    const l = body[i]!;
    if (!isRow(l)) return false;
    if (SEP_RE.test(l)) {
      if (i !== 1 || !isDataRow(body[0]!)) return false;
      continue;
    }
    if (cellCount(l) !== columns) return false;
  }
  return true;
}

/**
 * Whether what stands as the page's header may be a row: a table of words at the top of its page, where the page before
 * ends in one of as many columns. The extractor writes both alike, and no header is better than a wrong one (62.0).
 */
function mayBeRow(text: string, header: string, columns: number, pageBefore: string | undefined): boolean {
  const all = lines(text);
  const at = all.findIndex(isRow);
  return (
    at <= MAX_EDGE_LINES &&
    all[at]!.trim() === header &&
    !all.slice(0, at).some((l) => isLongEdge(l) || CAPTION_RE.test(l)) &&
    !all.slice(at + 2).some((l) => isRow(l) && isDataRow(l)) &&
    pageBefore !== undefined &&
    trailingTableHeader(pageBefore)?.columns === columns
  );
}

/** The table the page ends inside: its header row and separator, and its column count. */
export function trailingTableHeader(text: string): { header: string; columns: number } | null {
  const all = lines(text);
  let end = all.length - 1;
  for (let skipped = 0; end >= 0 && !isRow(all[end]!) && skipped < MAX_EDGE_LINES; end -= 1, skipped += 1) {
    if (isLongEdge(all[end]!, true)) return null;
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
    if (isLongEdge(all[start]!)) return null;
  }
  const first = all[start];
  if (first === undefined || !isRow(first) || SEP_RE.test(first)) return null;
  // A header of its own: the next line is a separator — unless the "header"
  // is a row of figures the extractor put a separator under.
  const second = all[start + 1];
  if (second !== undefined && SEP_RE.test(second) && !isDataRow(first)) return null;
  return cellCount(first);
}

/**
 * The header to give a page whose opening rows continue a table from an
 * earlier page, and the page it is on; or null. `pageBefore(n)` is the text
 * of the page `n` pages before this one (1 = the previous page). Middle pages
 * that are all header-less rows of as many columns are walked past.
 */
export function continuedTableHeaderAcross(
  pageText: string,
  pageBefore: (back: number) => string | undefined,
): { header: string; back: number } | null {
  const columns = headerlessOpeningColumns(pageText);
  if (columns === null) return null;
  for (let back = 1; back <= MAX_PAGES_BACK; back += 1) {
    const text = pageBefore(back);
    if (text === undefined) return null;
    if (isWholeContinuation(text, columns)) continue;
    const prev = trailingTableHeader(text);
    if (!prev || prev.columns !== columns) return null;
    // A "header" of figures is a fragment's first row: its real header is not known.
    const names = prev.header.split("\n")[0]!;
    if (isDataRow(names) || mayBeRow(text, names, columns, pageBefore(back + 1))) return null;
    return { header: prev.header, back };
  }
  return null;
}
