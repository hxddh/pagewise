import { quotesPassage } from "./active-selection";
import { splitQuote } from "./quoted-draft";
import { estimateTokens } from "./token-estimate";

/** The most of a passage that goes with a question (55.0): it was 500 characters, a third of a paragraph of law. */
export const MAX_QUOTE = 4_000;

/** The share of the model's window one passage may take: a page of Chinese is more than an 8k one holds. */
const WINDOW_SHARE = 0.1;

/** Says in the quote itself where it was cut: the model reads the line, `QuoteChip` words it for the reader. */
const CUT = /…\n\[Cut here: the first (\d+) of (\d+) characters selected\.\]$/;

export interface CutQuote {
  text: string;
  /** Characters kept and selected, when the passage was longer than what goes along. */
  cut: { shown: number; total: number } | null;
}

export function splitCut(quote: string): CutQuote {
  const m = CUT.exec(quote);
  return m ? { text: `${quote.slice(0, m.index)}…`, cut: { shown: Number(m[1]), total: Number(m[2]) } } : { text: quote, cut: null };
}

/** `text` up to `limit`, not through a surrogate pair (`𝑥` from a TeX PDF), a table's row or a word where that costs little. */
function head(text: string, limit: number): string {
  const end = /[\ud800-\udbff]/.test(text[limit - 1] ?? "") ? limit - 1 : limit;
  const kept = text.slice(0, end);
  if (/\s/.test(text[end] ?? "")) return kept.trimEnd();
  const at = Math.max(kept.lastIndexOf("\n"), text.includes("\n") ? -1 : kept.lastIndexOf(" "));
  return (at > end * 0.85 ? kept.slice(0, at) : kept).trimEnd();
}

/** A passage as it goes with a question to a model with a window of `contextTokens`: whole, or cut and saying so. */
export function cutQuote(quote: string, contextTokens?: number): string {
  const { text, cut } = splitCut(quote);
  const own = cut ? text.slice(0, -1) : text;
  const room = contextTokens ? Math.floor(contextTokens * WINDOW_SHARE) : Infinity;
  let kept = own.length > MAX_QUOTE ? head(own, MAX_QUOTE) : own;
  for (let cost = estimateTokens(kept); cost > room; cost = estimateTokens(kept)) kept = head(kept, Math.floor((kept.length * room) / cost));
  return kept === own ? quote : `${kept}…\n[Cut here: the first ${kept.length} of ${cut?.total ?? own.length} characters selected.]`;
}

/** Whether the question carries the passage itself, as the quote over it: it is not sent a second time (55.0). */
export function carriesPassage(question: string, passage: string): boolean {
  const { quote } = splitQuote(question);
  return !!quote && !!passage.trim() && quotesPassage(quote, passage);
}
