/**
 * A figure searched for in one writing and printed in another (57.0): 30天 for 三十日, $500,000 for
 * "five hundred thousand dollars". Read by the parser that checks answers' figures; nothing here is
 * part of the index, so a search with no figure in it costs what it did.
 */
import { CN_FOLLOW_RE, EN_FOLLOW_RE } from "./figures/lexicon";
import { prepareText, quantities, type Quantity } from "./quantities";

const ONES = " one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
const NUMBER_WORD = [...ONES, ...TENS, "hundred", ...Object.keys(SCALES)].filter(Boolean).sort((a, b) => b.length - a.length).join("|");
const NUMBER_WORDS_RE = new RegExp(`\\b(?:${NUMBER_WORD})(?:[\\s-]+(?:and\\s+)?(?:${NUMBER_WORD}))+\\b`, "gi");
const HAS_SCALE = /\b(?:hundred|thousand|million|billion)\b/i;

/** "one million two hundred and fifty thousand" as a number; null when the words are not one. */
function spelledOut(words: string): number | null {
  let [total, section, last] = [0, 0, Infinity];
  for (const word of words.toLowerCase().split(/[\s-]+/)) {
    if (word === "and") continue;
    const scale = SCALES[word];
    if (scale) {
      if (section === 0) return null;
      [total, section, last] = [total + section * scale, 0, Infinity];
    } else if (word === "hundred") {
      if (section === 0 || section > 99) return null;
      [section, last] = [section * 100, 100];
    } else {
      const [one, ten] = [ONES.indexOf(word), TENS.indexOf(word)];
      const value = ten > 0 ? ten * 10 : one;
      // Each part is smaller than the one before it: "two three hundred" is not a number.
      if (value >= last || (last < 100 && (last < 20 || one > 9))) return null;
      [section, last] = [section + value, value];
    }
  }
  return total + section;
}

/** The figures of a text; `words` holds what stood where a number written out in English was put in digits. */
interface Figures {
  text: string;
  words: Map<string, string>;
  figures: Quantity[];
}

function read(text: string): Figures {
  const words = new Map<string, string>();
  const plain = HAS_SCALE.test(text)
    ? text.replace(NUMBER_WORDS_RE, (run) => {
        const value = HAS_SCALE.test(run) ? spelledOut(run) : null;
        if (value === null) return run;
        words.set(String(value), run);
        return String(value);
      })
    : text;
  return { text: plain, words, figures: quantities(plain) };
}

const MAX_CACHED = 2_000;
const cache = new Map<string, Figures>();

function figuresOf(text: string): Figures {
  let found = cache.get(text);
  if (!found) {
    found = read(text);
    cache.set(text, found);
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
  }
  return found;
}

const near = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= 1e-9 * Math.max(1, Math.abs(a));
/** The same figure: `120万` with no unit is 120万元, but 30 days are not $30. */
const same = (a: Quantity, b: Quantity) =>
  a.kind === b.kind && near(a.base, b.base) && (a.dimension === b.dimension || a.dimension === null || b.dimension === null);

/** The figure as the text has it, with the unit after it: `三十日`, "five hundred thousand dollars". */
function surface(from: Figures, prepared: string, q: Quantity): string {
  const [start, end] = [q.start ?? 0, q.end ?? 0];
  const rest = prepared.slice(end, end + 40);
  const gap = /^\s?/.exec(rest)![0];
  const zh = CN_FOLLOW_RE.exec(rest.slice(gap.length));
  const unit = zh ? gap + zh[0] : (EN_FOLLOW_RE.exec(rest)?.[0] ?? "");
  const said = prepared.slice(start, end) + unit;
  return said.replace(/^\d+/, (digits) => from.words.get(digits) ?? digits).trim();
}

/** A query's figure: how the query writes it, and where a page has the same one. */
export interface QueryFigure {
  written: string;
  countIn: (page: string) => number;
  /** The first of them, in the page's own words. */
  surfaceIn: (page: string) => string | null;
}

/** The figures of a query worth looking for by value: not a bare small number, which is a label more often than an amount. */
export function queryFigures(query: string): QueryFigure[] {
  const asked = read(query);
  const prepared = prepareText(asked.text);
  return asked.figures
    .filter((q) => q.kind !== "" || q.dimension !== null || Math.abs(q.base) >= 1_000)
    .map((q) => ({
      written: surface(asked, prepared, q),
      countIn: (page) => figuresOf(page).figures.filter((p) => same(q, p)).length,
      surfaceIn: (page) => {
        const on = figuresOf(page);
        const hit = on.figures.find((p) => same(q, p));
        return hit ? surface(on, prepareText(on.text), hit) : null;
      },
    }));
}
