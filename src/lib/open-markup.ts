/**
 * Markup still being written, in the last lines of an answer as it streams (59.0): `**`, `` ` `` and `*` are
 * closed where the text stops, half a link is its words, and a table waits for the line under its head, which
 * alone makes it one. Shown raw, each was a flash of asterisks and pipes a moment before it was the thing itself.
 * One pass over the tail: what is not shown yet leaves it as it was, and it is not parsed again.
 */
export function settleOpenMarkup(tail: string): string {
  if ((tail.match(/^\s*```/gm)?.length ?? 0) % 2 === 1) return tail;
  let text = withoutHalfTable(tail);
  // Under a paragraph a lone dash makes it a heading, until the item's words come.
  text = text.replace(/\n[ \t]*(?:-+|=+|[*+])[ \t]*$/, "");
  const from = text.lastIndexOf("\n") + 1;
  return text.slice(0, from) + closed(text.slice(from).replace(/\[([^\]]*)\]\([^)]*$/, "$1"));
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").length;

function withoutHalfTable(text: string): string {
  const start = /(?:^|\n)[ \t]*\|[^\n]*(?:\n[ \t]*\|[^\n]*)*\n?$/.exec(text);
  if (!start) return text;
  const [head, rule] = start[0].replace(/^\n/, "").split("\n");
  const whole = rule !== undefined && /^[\s|:-]*-[\s|:-]*$/.test(rule) && cells(rule) >= cells(head!);
  return whole ? text : text.slice(0, start.index);
}

function closed(line: string): string {
  let code = -1;
  let strong = -1;
  let em = -1;
  let settled = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\") i += 1;
    else if (line[i] === "`") code = code < 0 ? i : -1;
    else if (line[i] === "*" && code < 0) {
      if (line[i + 1] === "*") {
        strong = strong < 0 ? i : -1;
        i += 1;
        if (strong < 0) settled = i + 1;
      } else if (em >= 0) {
        em = -1;
        settled = i + 1;
      } else if (/[^\s*]/.test(line[i + 1] ?? "") && !/[A-Za-z0-9]/.test(line[i - 1] ?? "")) em = i;
      else if (i === line.length - 1) return closed(line.slice(0, i));
    }
  }
  if (code < 0 && strong < 0 && em < 0) return line;
  if (code >= 0) return line.length === code + 1 ? closed(line.slice(0, code)) : closed(`${line.trimEnd()}\``);
  const open = Math.max(strong, em);
  // A star at the very end is half of the mark that closes it.
  const said = settled === line.length ? line : line.replace(/[\s*]+$/, "");
  if (said.length <= open) return closed(line.slice(0, open));
  return said + (em > strong ? "*" : "") + (strong >= 0 ? "**" : "") + (em >= 0 && em < strong ? "*" : "");
}
