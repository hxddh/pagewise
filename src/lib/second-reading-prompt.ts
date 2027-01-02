import { inlineData } from "./prompt-fence";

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
  /** The rules in `citation-check.ts` find nothing against it, and it gives a figure worked out from the passage. */
  worked?: boolean;
  /** A figure, a limit or a struck word is against it (62.0): asked about on its own, or not at all. */
  hard?: boolean;
}

export function secondReadingRequest(items: readonly Compared[]): string {
  const body = items.map((x, i) => `${i + 1}. SOURCE: ${inlineData(x.passage, Infinity)}\n   CLAIM: ${inlineData(x.claim, Infinity)}`).join("\n\n");
  return `${body}\n\nAnswer for items 1 to ${items.length}.`;
}

const VERDICT = /\**(\d+)\**\s*[:.)\-–]?\s*\**([SD])\**/g;
const ONLY_VERDICTS = /^\s*(?:\**\d+\**\s*[:.)\-–]?\s*\**[SD]\**(?:[\s,;.]+|$))+$/;

/**
 * The verdicts by item: true for a contradiction, null where the model gave no letter or two different ones. Only of a
 * reply that is verdicts and nothing else (62.0): "1. Section 2D" read as a mark on the second.
 */
export function parseSecondReading(text: string, count: number): Array<boolean | null> {
  const out: Array<boolean | null> = Array.from({ length: count }, () => null);
  if (!ONLY_VERDICTS.test(text)) return out;
  const seen = new Set<number>();
  for (const m of text.matchAll(VERDICT)) {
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

/**
 * Asked last, of a sentence both readings marked and the rules pass (52.0). What was still marked wrongly
 * was right by a sum: a loss down from 41 to 23.5 million is "17.5 million less". Told to do the sum
 * and only then to judge, the same small model does it. Only a claim that `needsSum` is asked about: of one whose
 * figures are all in the passage it let go two revenues given to each other's quarter.
 */
export const WORK_PROMPT = `A claim cites a source. Decide whether the claim is true of the source.
Take each figure, date, unit, direction and party in the claim in turn. For one that is not in the source word for word, work it out: subtract, add, multiply, convert the unit, or compare the two values, and write the sum.
Be brief. Then write one last line: VERDICT: S if every one of them agrees with the source, or VERDICT: D if one of them does not.`;

/** Asked of a quote that shares too little with its sentence to be told by the words (62.0): whether it is evidence for it at all. */
export const SUPPORT_PROMPT = `You check whether a quoted passage is evidence for a sentence.
First write, in at most 20 words, what the passage says on the sentence's subject.
Then write one last line: VERDICT: S if the passage says what the sentence says, or it follows from the passage, or VERDICT: D if the passage is about something else or leaves the sentence's point unsaid.
Other words, another language, rounding, a figure worked out from the passage, or a detail left out are S.`;

const figuresIn = (text: string) => new Set([...text.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ""))));

/** Whether the claim gives a figure its passage does not: one that can only be right by a sum. */
export function needsSum(claim: string, passage: string): boolean {
  const given = figuresIn(passage);
  return [...figuresIn(claim)].some((n) => !given.has(n));
}

/** The room its answer takes, over a short call's. */
export const COMPARE_TOKENS = 140;

export function compareRequest(x: Compared): string {
  return `SOURCE: ${inlineData(x.passage, Infinity)}\nCLAIM: ${inlineData(x.claim, Infinity)}`;
}

/** True for a contradiction, null where no verdict came: it is the last line, and that line is nothing else. */
export function parseCompared(text: string): boolean | null {
  const last = /^[\s*_#>-]*VERDICT[\s*_:：-]*([SD])[\s*_.]*$/.exec(text.trim().split("\n").at(-1)!);
  return last ? last[1] === "D" : null;
}
