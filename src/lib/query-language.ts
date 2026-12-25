/**
 * Words looked for in a language the document is not in (52.0). "违约金是多少" finds nothing in an English
 * contract, and "no hits" then read as "the document does not say". Told by script, which needs no model:
 * Chinese, Japanese and Korean on one side, Latin letters on the other.
 */
const EAST_ASIAN = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;
const LATIN_WORD = /[A-Za-z\u00c0-\u024f]{2,}/g;
/** As much of the document as it takes to tell. */
const SAMPLE_CHARS = 20_000;

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** The document's language, when `words` are in the other script; null when they agree, or either is mixed. */
export function otherLanguage(words: string, pages: ReadonlyArray<{ text: string }>): string | null {
  const [asian, latin] = [count(words, EAST_ASIAN), count(words, LATIN_WORD)];
  if (asian + latin === 0 || (asian > 0 && asian < latin * 6)) return null;
  let sample = "";
  for (const p of pages) if ((sample += p.text).length > SAMPLE_CHARS) break;
  const [docAsian, docLatin] = [count(sample, EAST_ASIAN), count(sample, LATIN_WORD)];
  if (asian > 0) return docLatin > 40 && docAsian * 10 < docLatin ? "English (or another language in Latin letters)" : null;
  if (docAsian <= 80 || docLatin * 5 >= docAsian) return null;
  if (count(sample, /[\uac00-\ud7af]/g) * 2 > docAsian) return "Korean";
  return count(sample, /[\u3040-\u30ff]/g) * 5 > docAsian ? "Japanese" : "Chinese";
}

/** Said with a search that found none of its words. */
export function otherLanguageHint(language: string): string {
  return `The document is in ${language}; these words are not, so finding none says nothing. Search again with the words it would use, and tell the reader which you searched for.`;
}

/** Said to an answer that gives up without having searched in the document's language. */
export function otherLanguageMessage(language: string): string {
  return (
    `Reading check — the document is in ${language}, and you have not searched it in that language. Search now for the words it would use, read what you find, ` +
    'then answer in the reader\'s language, citing each fact right after it as 〔pN "exact words from page N"〕, and say which words you searched for. ' +
    "If it is still not there, say so and end that sentence with 〔—〕."
  );
}
