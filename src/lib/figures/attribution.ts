/**
 * Whether a figure the passage states is said of the right thing (v49).
 *
 * "The placebo group lost 12.4%" over "by 12.4% in the velotinide group and by
 * 2.1% in the placebo group": every number is in the passage, so nothing that
 * looks for numbers can object. What gives it away is the words: those beside
 * the figure in the claim stand beside another figure of the same kind in the
 * passage, and not beside this one. That is reported only where the claim's
 * words point to one other figure, name nothing of this one's own, and the
 * sentence compares nothing — in a comparison the other's name belongs there.
 */
import { CURRENCY_DIMS, DOWN_WORDS, DOWN_ZH, NEUTRAL_CHANGE, UP_WORDS, UP_ZH } from "./lexicon";
import { movementOf, statementAround } from "./movement";
import { prepareText, quantities, type Quantity } from "./read";

type StatedIn = (q: Quantity, context: readonly Quantity[]) => boolean;

const STOP = new Set(
  "the and for with that this from was were are is its has had have been than not but who which their his her our your they will would can may must shall into over under about after before during per each all any some more most less least only also as at by in of on to an a it be or no up down out off when where while versus compared other others same total amount number value rate level percent percentage points point year years month months day days figure stood came reached rose fell increased decreased grew declined did does do nearly almost around roughly approximately just within least without with lacking no not only also further again then still now".split(" "),
);
/** Words of a comparison: the other thing is named because it is compared with. */
const COMPARES_RE =
  /\b(?:than|versus|vs|against|compared|relative|while|whereas|between|both|respectively|either|exceed\w*|above|below|beyond|over|difference|gap|combined|together|sum|total\w*|times|twice|half|out\s+of|from|average\w*|if)\b|比|较|于(?!\d|\s*(?:19|20))|分别|之间|相差|合计|共计|总计|累计|倍|以上|以下|从|由|平均|均|如果|若|都|两/i;
/** Not one exact figure: "at least 12%" is borne out by another's 20%, and "not 12%" by anything. */
const OPEN_RE =
  /[≥≤<>~～]|\b(?:at\s+(?:least|most)|up\s+to|under|fewer|less|more|max\w*|min\w*|no|not|never|without|cannot|neither|nor|about|around|roughly|approximately|nearly|almost|some)\b|n['’]t\b|至少|至多|最多|最少|最高|最低|不|未|没有|超过|超出|大约|约(?!定|束)|近(?!期|年)|左右|上下/i;
/** The thing is named by looking back: whose figure this is, these words do not say. */
const LOOKS_BACK_RE = /\b(?:its?|they|their|them|this|that|these|those|which|same|he|she|his|her|former|latter)\b|其(?!他|中)|该|它|此|这|前者|后者|上述|同一/i;
/** "the division", "segment sales": a noun already introduced, taken up again. */
const TAKEN_UP_RE = /(?:^\s*|\bthe\s+)([a-z][a-z'’-]{2,})/gi;
/** When, not who: "12% initially and 20% after treatment" is one thing measured twice. */
const WHEN_RE =
  /\b(?:after|before|following|during|since|until|upon|once|when|post|pre|at\s+(?:baseline|week|month|day|year|the\s+(?:end|start))|in\s+the\s+(?:first|second|third|final|last|next))\b.*|\b(?:initial(?:ly)?|final(?:ly)?|later|earlier|early|late|first|second|third|last|next|baseline|then|now|subsequent(?:ly)?|eventual(?:ly)?|current(?:ly)?|previous(?:ly)?)\b|[一-鿿]{0,6}(?:之?[前后]|期间|时|阶段|初期|末期|周|月|季度)(?![一-鿿]*[组群])/gi;
/** Which way it went is the movement check's to read, and names nothing. */
const MOVES_RE = new RegExp(`\\b(?:${UP_WORDS}|${DOWN_WORDS}|${NEUTRAL_CHANGE})\\b|${UP_ZH}|${DOWN_ZH}|继续|进一步|其中|已满|不满`, "gi");
/** The same, in another clause of the claim: "better than control, at 91.4%". */
const AGAINST_RE = /\b(?:than|versus|vs|against|compared|relative|whereas|while)\b|比|较|相对|[优高低大小多少劣强弱快慢长短]于|不如|不及/i;
const EN_WORD_RE = /[a-z][a-z'’-]{2,}/g;
const stem = (w: string) => w.replace(/['’]s$/, "").replace(/(?:ies)$/, "y").replace(/(?:ing|ed|es|s)$/, "");

/** What a stretch of text names: English words by their stem, Chinese by pairs of characters. */
function names(text: string): Set<string> {
  const out = new Set<string>();
  const low = text.toLowerCase().replace(MOVES_RE, " ");
  for (const [y] of low.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)) out.add(y);
  for (const [w] of low.matchAll(EN_WORD_RE)) if (!STOP.has(w)) out.add(stem(w));
  for (const [run] of low.matchAll(/[一-鿿]+/g)) {
    const kept = run.replace(/[的了为是达到在约和与及其将应可即]/g, " ");
    for (const part of kept.split(" ")) for (let i = 0; i + 2 <= part.length; i += 1) out.add(part.slice(i, i + 2));
  }
  return out;
}

const isTime = (q: Quantity) => q.dimension === "date" || q.dimension === "quarter" || q.dimension === "clock";
const isYear = (q: Quantity) => q.kind === "" && /^(?:FY\s*)?(?:19|20)\d{2}$/i.test(q.text.trim());
/** Figures one could be mistaken for the other: the same unit, and both amounts of change or neither. */
const alike = (a: Quantity, b: Quantity) =>
  a.kind === b.kind &&
  (a.dimension === b.dimension || (CURRENCY_DIMS.has(a.dimension) && CURRENCY_DIMS.has(b.dimension))) &&
  Boolean(a.points) === Boolean(b.points) &&
  isYear(a) === isYear(b) &&
  a.per === b.per;
/** What a bare number counts or measures: "3.7 V" and "500 full cycles" are not of a kind. */
const measure = (text: string, q: Quantity) => /^\s*(?:full\s+|个)?([a-zµ°]+|[一-鿿])?/i.exec(text.slice(q.end))![1]?.toLowerCase().replace(/s$/, "") ?? "";

export function misattributed(rawClaim: string, rawContext: string, statedIn: StatedIn): string[] {
  const claim = prepareText(rawClaim);
  const context = prepareText(rawContext);
  const cjk = (t: string) => /[一-鿿]/.test(t);
  // In another language there are no words to compare.
  if (cjk(claim) !== cjk(context) || AGAINST_RE.test(claim)) return [];
  const claimQs = quantities(rawClaim).filter((q) => q.start !== undefined);
  const ctx = quantities(rawContext).filter((q) => q.start !== undefined && q.end !== undefined);
  const around = (text: string, q: Quantity) => {
    const { head, tail } = statementAround(text, q);
    return { text: `${head} ${tail}`, names: names(`${head} ${tail}`), who: names(`${head.replace(WHEN_RE, " ")} ${tail.replace(WHEN_RE, " ")}`) };
  };
  return claimQs.flatMap((q) => {
    if (isTime(q) || isYear(q)) return [];
    const at = ctx.filter((c) => statedIn(q, [c]));
    if (at.length === 0) return [];
    const mine = around(claim, q);
    if (COMPARES_RE.test(mine.text) || OPEN_RE.test(mine.text)) return [];
    const role = movementOf(claim, q).role;
    const own = at.map((c) => around(context, c));
    if (own.some((x) => LOOKS_BACK_RE.test(x.text))) return [];
    const others = ctx.filter((c) => !at.includes(c) && alike(c, q) && (q.kind !== "" || q.dimension !== null || measure(context, c) === measure(claim, q)) && !statedIn(q, [c]) && (movementOf(context, c).role === "change") === (role === "change"));
    // A claim that has the other figure too has told them apart, or swaps both: not this check's to say.
    if (others.some((o) => claimQs.some((c) => c !== q && statedIn(c, [o])))) return [];
    // Its own name anywhere in the claim clears it; another's counts only beside the figure.
    const said = names(claim);
    for (const o of others) {
      const theirs = around(context, o);
      if (OPEN_RE.test(theirs.text)) continue;
      if (own.some((x) => [...x.text.matchAll(TAKEN_UP_RE)].map((m) => stem(m[1]!.toLowerCase())).some((w) => said.has(w) && theirs.names.has(w)))) continue;
      const onlyTheirs = [...theirs.names].filter((w) => !own.some((x) => x.names.has(w)));
      const onlyMine = [...new Set(own.flatMap((x) => [...x.names]))].filter((w) => !theirs.names.has(w));
      // "… and 48.3%", "in 2024 it reached …": the thing is named earlier, so nothing here says whose it is.
      if (own.some((x) => ![...x.who].some((w) => onlyMine.includes(w)))) continue;
      const forThem = onlyTheirs.filter((w) => mine.names.has(w)).length;
      const forMe = onlyMine.filter((w) => said.has(w)).length;
      // One shared word can be chance: the claim must say most of what sets the other apart.
      if (forThem >= 2 && forThem * 2 >= onlyTheirs.length && forMe === 0) return [`${q.text} (of another: ${o.text})`];
    }
    return [];
  });
}
