/**
 * One spreadsheet-safe CSV cell (v42.1).
 *
 * A cell is text from a PDF somebody else wrote, so it is treated as hostile:
 *
 *   - Every line break — CRLF, a lone CR, LF, U+2028/2029, NEL, VT, FF — is
 *     folded to a space. Excel and LibreOffice read a lone CR as a row break,
 *     so `a\r=1+1` left alone starts a new row whose first cell is a formula.
 *   - Invisible characters before the first visible one (zero-width spaces,
 *     joiners, BOM, soft hyphen, bidi marks, control codes, a blank Braille cell) are dropped, so they cannot hide
 *     a leading `=` from the check below.
 *   - A cell whose first character a spreadsheet may run — `= + - @`, tab, CR,
 *     `|` (DDE), or their full-width forms `＝ ＋ － ＠ ｜` — is prefixed with
 *     `'` so it is read as text. A plain number (`-5%`, `-1,200`, `+3.5`) is
 *     left alone: it is what the cell means, and no spreadsheet runs it.
 *   - A cell holding a quote, comma, CR or LF is quoted, with quotes doubled.
 */

const LEADING_INVISIBLE =
  /^[\s\p{Cc}\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0]+/u;
const LINE_BREAKS = /[\r\n\u000B\u000C\u0085\u2028\u2029]+/g;
const FORMULA_LEAD = /^[=+\-@\t\r|\uFF1D\uFF0B\uFF0D\uFF20\uFF5C\u2212]/u;
/** A signed number, optionally grouped, decimal, percent or currency — not a formula. */
const PLAIN_NUMBER = /^[+-]?[$\u20AC\u00A3\u00A5]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/u;

export function csvSafeCell(value: string): string {
  const clean = value.replace(LINE_BREAKS, " ").replace(LEADING_INVISIBLE, "").trim();
  const runnable = FORMULA_LEAD.test(clean) && !PLAIN_NUMBER.test(clean);
  const safe = runnable ? `'${clean}` : clean;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
