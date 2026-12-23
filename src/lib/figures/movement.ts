/**
 * What the words beside a figure say it is (v48): an amount of change, a level
 * reached, a level left — and which way. One reading, used wherever it
 * matters: a change of 200 bps is points and not a rate, "fell to 5%" is not
 * "fell 5%", and two statements disagree about direction only when both speak
 * of a change or both of a level reached. Until v48 each of those had word
 * lists of its own, and every fix to one missed the others.
 */
import { APPROX, BASIS_POINTS_AFTER_RE, DENIED_RE, DOWN_WORDS, DOWN_ZH, LOSS_WORDS, NEUTRAL_CHANGE, PERCENT_POINTS_AFTER_RE, PROFIT_WORDS, UP_WORDS, UP_ZH } from "./lexicon";

/** `null` is what a figure with no such words beside it is: a plain statement. */
export type Role = "change" | "to" | "from" | null;
export interface Movement {
  role: Role;
  dir: 1 | -1 | 0;
  /** The word the direction was read from. */
  word: string;
}
type Span = { start?: number; end?: number };

const WORD_RE = new RegExp(`\\b(?:${UP_WORDS}|${DOWN_WORDS})\\b|\\b(?:up|down)(?=\\s+(?:by|from|about|approximately|nearly|almost|roughly|some|over)?\\s*[-+$€£¥￥(]?\\d)|${UP_ZH}|${DOWN_ZH}`, "gi");
/** After an amount, a comparison is a direction too: "5% lower". */
const BEHIND_RE = new RegExp(`${WORD_RE.source}|\\b(?:higher|lower)\\b`, "gi");
const DOWN_RE = new RegExp(`^(?:${DOWN_WORDS}|down|lower|${DOWN_ZH})$`, "i");
const CHANGE = `(?:\\b(?:${UP_WORDS}|${DOWN_WORDS}|${NEUTRAL_CHANGE}|up|down)|${UP_ZH}|${DOWN_ZH}|变动|改善)`;
const LEAD = `(?:${APPROX}\\s*|[$€£¥￥₩₹(+]\\s*|[A-Z]{3}\\s+)*$`;
const TO_RE = new RegExp(`(?:\\bto|\\breach(?:ed|es)?|\\bstands?\\s+at|至|到|达)\\s*${LEAD}`, "i");
const FROM_RE = new RegExp(`(?:\\bfrom|\\bthan|\\bcompared\\s+(?:with|to)|\\bversus|\\bvs\\.?|从|由|较|比)\\s*(?:the\\s+|a\\s+|an\\s+)?${LEAD}`, "i");
const CHANGE_BEFORE_RE = new RegExp(`(?:${CHANGE}\\s*(?:by|of|了|为|:|：)?\\s*|\\bby\\s*|\\b(?:increase|decrease|decline|reduction|rise|drop|fall|gain|change)\\b[^.]{0,40}\\bof\\s*)${LEAD}`, "i");
const CHANGE_AFTER_RE = new RegExp(
  `^\\s*(?:%|bps?\\b|basis\\s+points?\\b|percentage\\s+points?\\b|个?基点|个?百分点|°\\s?F\\b|℉|°\\s?C\\b|℃|degrees?\\s+\\w+\\b|华氏度?)?\\s*的?\\s*(?:(?:increases?|decreases?|rises?|gains?|jumps?|climbs?|surges?|declines?|drops?|falls?|dips?|slides?|cuts?|hikes?|reductions?|swings?|shifts?|moves?|higher|lower|warmer|cooler|changes?|improvements?|deteriorations?|widening|narrowing|expansion|contraction)\\b|${UP_ZH}|${DOWN_ZH})(?!\\s*(?:到|至|\\bto\\b))`,
  "i",
);
/** The low end of a range before the figure ("rose 100 to 200 bps"): both ends are read alike. */
const RANGE_LOW_END_RE = /[-+]?\d[\d.,]*\s*(?:%|bps|basis\s+points?|个?基点|°\s?F|℉)?\s*(?:[-–—~]|\bto\b|至|到)\s*$/i;
const FROM_TO_RE = /(?:\bfrom\b|从|由)[^,;，；。]*$/i;

/** Where one clause ends: , ; : and sentence ends, not the point of a decimal or the comma of a thousand. */
const isCut = (text: string, i: number): boolean => {
  const ch = text[i]!;
  if (/[;:，；：。!?！？\n|]/.test(ch)) return true;
  return (ch === "," || ch === ".") && !(/\d/.test(text[i - 1] ?? "") && /\d/.test(text[i + 1] ?? ""));
};
const JOIN_RE = /\b(?:and|but|while|whilst|whereas|although|though)\b|而|但|同时|并且|、/gi;
/** A clause is read this far on each side, so a table with no punctuation costs no more per figure than a sentence does. */
const REACH = 160;

/** The words before and after a figure in its own statement: its clause, cut at a conjunction that starts another. */
export function statementAround(text: string, q: Span): { head: string; tail: string } {
  const start = q.start ?? 0;
  const end = q.end ?? text.length;
  let from = start;
  while (from > 0 && start - from < REACH && !isCut(text, from - 1)) from -= 1;
  let to = end;
  while (to < text.length && to - end < REACH && !isCut(text, to)) to += 1;
  let head = text.slice(from, start);
  let tail = text.slice(end, to);
  const joins = [...head.matchAll(JOIN_RE)];
  if (joins.length > 0) head = head.slice(joins.at(-1)!.index! + joins.at(-1)![0].length);
  const next = tail.search(new RegExp(JOIN_RE.source, "i"));
  if (next >= 0) tail = tail.slice(0, next);
  return { head, tail };
}

/** "raised rates 25 bps": the thing moved stands between the word and its amount. Points only — a price or a count is read as a level. */
const MOVED_BY_POINTS_RE = new RegExp(`${CHANGE}\\s*(?:[A-Za-z]+\\s+){1,4}$|(?:${UP_ZH}|${DOWN_ZH})[^\\d，。；]{1,16}$`, "i");

const NOTHING: Movement = { role: null, dir: 0, word: "" };

/** How the text speaks of the figure at `q`. */
export function movementOf(text: string, q: Span): Movement {
  if (q.start === undefined) return NOTHING;
  const { head: whole, tail } = statementAround(text, q);
  // "from 1.5% to 2%" is two levels; "rose 100 to 200 bps" is one change with two ends.
  const head = FROM_TO_RE.test(whole) ? whole : whole.replace(RANGE_LOW_END_RE, "");
  const after = CHANGE_AFTER_RE.exec(tail);
  const role: Role = TO_RE.test(head) ? "to" : FROM_RE.test(head) ? "from" : CHANGE_BEFORE_RE.test(head) || after || ((BASIS_POINTS_AFTER_RE.test(tail) || PERCENT_POINTS_AFTER_RE.test(tail)) && MOVED_BY_POINTS_RE.test(head)) ? "change" : null;
  if (role === null || DENIED_RE.test(head + tail)) return { role, dir: 0, word: "" };
  const before = [...head.concat(text.slice(q.start, q.start + 2)).matchAll(WORD_RE)].map((m) => m[0]);
  const behind = after && role === "change" ? [...after[0].matchAll(BEHIND_RE)].map((m) => m[0]) : [];
  const word = behind[0] ?? before.at(-1) ?? "";
  const isDown = (w: string) => DOWN_RE.test(w);
  // "may increase or decrease by 5%" says neither.
  if (word === "" || (/\bor\b|或/i.test(head) && new Set(before.map(isDown)).size > 1)) return { role, dir: 0, word: "" };
  return { role, dir: isDown(word) ? -1 : 1, word };
}

/** Between "Net income" and its figure: a copula, a period, a level reached — not "includes a", not a change. */
const LINK_RE = new RegExp(
  `^(?:\\s|was|were|is|are|of|at|for|in|the|a|an|year|fiscal|FY|(?:19|20)\\d{2}|year\\s+ended|came|stood|totall?ed|amounted|negative|minus|负|为|是|达到?|约|:|${APPROX}|[-$€£¥￥₩₹(])*(?:.*\\bto\\s*|.*[至到]\\s*)?${LEAD}`,
  "i",
);
const NATURE_RE = new RegExp(`(?<![a-z])(?:(?:${PROFIT_WORDS})\\s*\\(loss(?:es)?\\)|(?:${PROFIT_WORDS}|${LOSS_WORDS})(?![a-z]))`, "gi");
const NATURE_AFTER_RE = new RegExp(`^\\s*(?:(?:net|operating|one-off|disposal)\\s+)?(?:${PROFIT_WORDS}|${LOSS_WORDS})(?![a-z])`, "i");
const LOSS_WORD_RE = new RegExp(`(?:${LOSS_WORDS})`, "i");

/** Whether the figure is stated as a profit (1) or a loss (-1), by the noun it is the value of; 0 when neither is said. */
export function profitOrLoss(text: string, q: Span): 1 | -1 | 0 {
  const { head, tail } = statementAround(text, q);
  if (q.start === undefined || DENIED_RE.test(head + tail)) return 0;
  const after = NATURE_AFTER_RE.exec(tail)?.[0];
  if (after) return LOSS_WORD_RE.test(after) ? -1 : 1;
  const noun = [...head.matchAll(NATURE_RE)].at(-1);
  if (!noun || /\(/.test(noun[0])) return 0;
  const link = head.slice(noun.index! + noun[0].length);
  if (!LINK_RE.test(link)) return 0;
  const negative = /negative|minus|负|-\s*$/i.test(link);
  return LOSS_WORD_RE.test(noun[0]) !== negative ? -1 : 1;
}
