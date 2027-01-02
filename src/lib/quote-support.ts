/**
 * Whether a quote can stand behind a sentence (61.0). Two words in common with the quote or the lines around it was the
 * rule, and "the Sieve-A design doubles the sampling rate" took the heading "3 Design of Sieve-A" for its evidence. What
 * the sentence says has to be in the quoted words themselves. Measured in `eval/support.eval.ts`, both ways: right quotes
 * kept, and wrong ones left out.
 */
import { NO_SUBJECT_RE } from "./citation-fixes";
import { judgeFigures } from "./figures/compare";
import { tokenize } from "./ranked-search";

const HAN = /\p{Script=Han}/u;
const PARTICLE = /[的了和是在与及或等对由中为以之其于被并该此这那有]/g;
/** How much of what a sentence says its quote has to say: by words, and in Chinese by characters, which another wording shares more of. */
const SHARE = 0.28;
const SHARE_HAN = 0.4;

/** What a text says: its words by their stems, and Chinese by the character. */
function content(text: string): Set<string> {
  const han = text.replace(NO_SUBJECT_RE, " ").replace(PARTICLE, " ").match(/\p{Script=Han}/gu) ?? [];
  return new Set([...tokenize(text.replace(/[*_`\\]|\p{Script=Han}/gu, " ")), ...han]);
}

const squash = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** The name of a section says what is under it, and nothing of its own. */
const isHeading = (quote: string, page: string) => page.split("\n").some((line) => /^\s*#{1,6}\s/.test(line) && squash(line).includes(squash(quote)));

/** Whether the two are in scripts that share no words: any quote with no figure against the sentence would do (62.0). */
export const wordsApart = (sentence: string, quote: string): boolean => HAN.test(sentence) !== HAN.test(quote);

/** `page`: the text of the page the quote is on, for its headings. */
export function bearsOut(sentence: string, quote: string, page = ""): boolean {
  if (isHeading(quote, page)) return false;
  // Across scripts only figures can be compared: the words are the quick model's to read (`wordsApart`).
  if (wordsApart(sentence, quote)) return judgeFigures(sentence, quote).contradicted.length === 0;
  const [said, quoted] = [content(sentence), content(quote)];
  const shared = [...said].filter((x) => quoted.has(x)).length;
  return shared >= Math.max(1, Math.min(2, said.size)) && shared >= said.size * (HAN.test(sentence) ? SHARE_HAN : SHARE);
}
