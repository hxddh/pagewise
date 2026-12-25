/**
 * The passage a question is about, at the head of its text (52.0).
 *
 * "Ask about this" used to put the raw quotation into the box, where it filled every line and pushed the
 * question out of sight. It is now a Markdown quote before the question — one string still, so a draft that
 * waits, fails or is edited keeps its passage — and the two boxes and the question's heading draw it apart.
 */
const QUOTE = /^((?:> ?[^\n]*(?:\n|$))+)\n*/;

export function splitQuote(text: string): { quote: string | null; rest: string } {
  const head = QUOTE.exec(text);
  if (!head) return { quote: null, rest: text };
  const quote = head[1]!.replace(/^> ?/gm, "").trim();
  return quote ? { quote, rest: text.slice(head[0].length) } : { quote: null, rest: text };
}

export function withQuote(quote: string | null, rest: string): string {
  const said = quote?.trim();
  if (!said) return rest;
  return `${said.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${rest}`;
}

/** A word the page broke at a line's end, put back together: "con- verged" (the page's own hyphens stay: "pre- and"). */
export function joinBrokenWords(text: string): string {
  return text.replace(/(\p{Ll})[-\u2010]\s+(?!(?:and|or|nor|to|und|oder|bis|et|ou)(?!\p{L}))(?=\p{Ll})/gu, "$1");
}
