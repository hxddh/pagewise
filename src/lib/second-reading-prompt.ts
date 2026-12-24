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

/**
 * A sentence the first reading marked, asked about on its own (51.0). To say what each side
 * states before judging lets go of the right ones ("48 hours", "two days"); to name the clash,
 * or to answer with a letter alone, let go of wrong ones too.
 */
export const COMPARE_PROMPT = `You check whether a claim contradicts the source text it cites.
First write, in at most 25 words, what the source says on the claim's exact point and what the claim says. Work out any sum, unit, date or rounding.
Then write one last line: VERDICT: S if both can be true, or VERDICT: D if they cannot both be true.
Other words, another language, rounding, equal units, a figure worked out from the source, or a detail left out are S. Another number, unit, year, direction, limit, party or row, or a "not" dropped or added, is D.`;

/** The room its answer takes, over a short call's. */
export const COMPARE_TOKENS = 140;

export function compareRequest(x: Compared): string {
  return `SOURCE: ${x.passage}\nCLAIM: ${x.claim}`;
}

/** True for a contradiction, null where no verdict came. */
export function parseCompared(text: string): boolean | null {
  const last = [...text.matchAll(/VERDICT\W*([SD])(?![A-Za-z])/g)].at(-1);
  return last ? last[1] === "D" : null;
}
