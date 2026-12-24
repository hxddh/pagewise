/**
 * An answer's cited sentences, read once more against the passages they cite
 * (50.0). The rules in `citation-check.ts` pass what they cannot settle, and
 * that was half of the wrong sentences. One call to the reader's quick model
 * takes all of an answer's sentences together, after the answer is complete.
 *
 * `eval/claims-model.eval.ts` measures it, with this prompt and this parser.
 */
export const SECOND_READING_PROMPT = `You compare claims with the source text they cite. For every item answer one letter:
S - the source supports the claim, or they agree. Other words, another language, rounding, equal units (150 basis points = 1.5 points), a figure worked out from the source, or a detail left out are all S.
D - they cannot both be true: another number, unit, year, direction (rose/fell), limit (at least/at most), party or row, or a "not" dropped or added.
Reply with one line and nothing else, such as: 1S 2D 3S`;

export interface Compared {
  claim: string;
  passage: string;
}

export function secondReadingRequest(items: readonly Compared[]): string {
  const body = items.map((x, i) => `${i + 1}. SOURCE: ${x.passage}\n   CLAIM: ${x.claim}`).join("\n\n");
  return `${body}\n\nAnswer for items 1 to ${items.length}.`;
}

/** The verdicts by item: true for a contradiction, null where the model gave no letter or two different ones. */
export function parseSecondReading(text: string, count: number): Array<boolean | null> {
  const out: Array<boolean | null> = Array.from({ length: count }, () => null);
  const seen = new Set<number>();
  for (const m of text.matchAll(/(\d+)\s*[:.)-]?\s*([SD])(?![A-Za-z])/g)) {
    const i = Number(m[1]) - 1;
    if (i < 0 || i >= count) continue;
    const wrong = m[2] === "D";
    out[i] = seen.has(i) && out[i] !== wrong ? null : wrong;
    seen.add(i);
  }
  return out;
}
