/**
 * Everyday opposites a claim and its passage can differ by (56.0): a filter that raises what the passage says it
 * lowers, one thing better than another where it is worse, a price that excludes what it includes, the other of two
 * documents prevailing. A word alone says nothing: "lowers latency and raises throughput" has both. So each is
 * read with what it is said of, and speaks only where the passage says the opposite of the very same thing, and
 * nowhere what the claim does.
 */

import { statedIn } from "./figures/compare";
import { prepareText, quantities, type Quantity } from "./figures/read";

const CJK = /[一-鿿]/;
const FILLER = new Set(
  ("the a an and or of in on at to for with by from as is are was were be been being its it this that these those their our his her has have had which who " +
    "than then also only both all any each some most more less much very slightly significantly substantially considerably markedly further overall about roughly by up down " +
    "will would shall can could may might must do does did not no we they new same such both during over under after before since until when while if").split(" "),
);
/** Words that say how a thing is measured, not which thing it is. */
const LOOSE = new Set("average total overall mean median level rate value amount number".split(" "));

const stem = (w: string) => w.replace(/['’]s$/, "").replace(/(?:ies)$/, "y").replace(/(?:es|s)$/, "");
/** What a stretch names, in order: Latin words by their stem, Chinese by pairs. */
function named(text: string): string[] {
  const out: string[] = [];
  for (const [w] of text.toLowerCase().matchAll(/[a-z][a-z0-9'’-]*|[一-鿿]+/g)) {
    if (CJK.test(w)) {
      const run = w.replace(/[的了将使其把会可能也都明显显著大幅略有所进一步]/g, " ");
      for (const part of run.split(" ")) for (let i = 0; i + 2 <= part.length; i += 1) out.push(part.slice(i, i + 2));
    } else if (!FILLER.has(w) && w.length > 1 && !/(?<!^(?:supp|fami|assemb|rep|month|year|week|dai))ly$/.test(w)) out.push(stem(w));
  }
  return out;
}
const share = (a: readonly string[], b: ReadonlySet<string>) => (a.length === 0 ? 0 : a.filter((w) => b.has(w)).length / a.length);

/** Where one statement ends and another begins. */
const STATEMENT = /[。；;!?！？\n，,：:]|\.(?=\s|$)|\s(?:and|but|while|whereas|yet|although|though)\s|但是?|而且?(?!是)|同时|并(?!非)|、/gi;
const SENTENCE = /[。；;!?！？\n]|\.(?=\s|$)/;
const DENIED = /\b(?:not|no|never|neither|nor|without|cannot|hardly|un(?:changed|affected))\b|n['’]t\b|不|未|没有|无(?!线|人)|并非/i;
/** Turns what comes after it about: "does not exclude", 并非不包含. */
const NOT = /\b(?:not|no|never|nothing|none|neither|nor|cannot)\b|n['’]t\b|不(?![仅但只论管])|未|没有?|并非/i;
const SUPPOSED = /\b(?:if|when|whenever|unless|as|where|should|may|might|can|could)\b|如|若|当|时|可/i;

/** Two ways one thing can go. Up and better are different things: a latency improves by falling. */
const WAYS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [
    /\b(?:rais(?:e|es|ed|ing)|r[io]ses?|risen|rising|increas(?:e|es|ed|ing)|boost(?:s|ed|ing)?|gr[eo]w(?:s|n|ing)?|climb(?:s|ed|ing)?|went\s+up|goes\s+up|lengthen(?:s|ed|ing)?|extend(?:s|ed|ing)?|enlarg(?:e|es|ed|ing)|doubled?)\b|提高|提升|增加|增长|增大|上升|上涨|上调|升高|升至|延长|扩大|加快/gi,
    /\b(?:lower(?:s|ed|ing)|reduc(?:e|es|ed|ing)|cut(?:s|ting)?|decreas(?:e|es|ed|ing)|fell|fall(?:s|en|ing)?|dropp(?:ed|ing)|drops?|declin(?:e|es|ed|ing)|shr[aiu]nk(?:s|ing)?|went\s+down|goes\s+down|shorten(?:s|ed|ing)?|halv(?:e|es|ed|ing))\b|降低|减少|减小|下降|下跌|下滑|下调|降至|缩短|缩小|减慢|放缓|回落/gi,
  ],
  [
    /\b(?:improv(?:e|es|ed|ing)|got\s+better|gets\s+better)\b|改善|好转|优化/gi,
    /\b(?:worsen(?:s|ed|ing)?|deteriorat(?:e|es|ed|ing)|degrad(?:e|es|ed|ing)|got\s+worse|gets\s+worse|harm(?:s|ed)?)\b|恶化|变差|变坏/gi,
  ],
];
const OTHER_THING = /^\s*(?:by|to|from|in|on|at|over|during|after|before|since|until|for|with|when|as|than|within|between|only|again|once|twice|\d)\b/i;

interface Move {
  dir: 1 | -1;
  word: string;
  /** What goes that way. */
  of: string[];
  sentence: string;
  /** Its own statement, with the subject it takes from the one before. */
  statement: string;
  loose: boolean;
}

/** What `text` says goes up or down, by one pair of words. */
function moves(text: string, [up, down]: readonly [RegExp, RegExp]): Move[] {
  const out: Move[] = [];
  for (const sentence of text.split(SENTENCE)) {
    let before = "";
    let at = 0;
    const parts: string[] = [];
    for (const m of sentence.matchAll(STATEMENT)) {
      parts.push(sentence.slice(at, m.index));
      at = m.index + m[0].length;
    }
    parts.push(sentence.slice(at));
    for (const part of parts) {
      const found = [...[...part.matchAll(up)].map((m) => ({ m, dir: 1 as const })), ...[...part.matchAll(down)].map((m) => ({ m, dir: -1 as const }))];
      if (found.length === 0) {
        if (named(part).length > 0) before = part;
        continue;
      }
      // Two in one breath ("rose after it was cut"): whose each is, these words do not say.
      const [first] = found;
      const { m, dir } = first!;
      const [head, tail] = [part.slice(0, m.index), part.slice(m.index + m[0].length)];
      const object = OTHER_THING.test(tail) ? "" : tail.split(/\s(?:by|to|from|in|on|at|over|during|after|before|for|with|when|as|than|within|per|through|because|due|using)\s|\(|（|\d/i)[0]!;
      const after = named(CJK.test(m[0]) ? object.replace(/^了/, "") : object);
      const own = named(head.replace(/\b(?:in|on|at|for|with|during|after|before|under|over|from|of|among)\s[^,]*$/i, (x) => (/^of\b/i.test(x) ? x : "")));
      const subject = after.length > 0 ? after : own.length > 0 ? own : named(head).length > 0 ? named(head) : named(before);
      const statement = `${before} ${part}`;
      if (named(head).length > 0) before = head;
      out.push({ dir, word: m[0].trim(), of: subject, sentence, statement, loose: found.length > 1 || DENIED.test(part) || SUPPOSED.test(part) });
    }
  }
  return out;
}

const years = (text: string): string[] => text.match(/(?<!\d)(?:19|20)\d{2}(?!\d)|\bQ[1-4]\b|[一二三四]季度/g) ?? [];

/** The claim's thing goes up where the passage has the same thing go down, and nowhere up. */
function otherWay(claim: string, passage: string): string | null {
  if (CJK.test(claim) !== CJK.test(passage) || DENIED.test(claim)) return null;
  const said = named(claim);
  const all = new Set(named(passage));
  for (const pair of WAYS) {
    const mine = moves(claim, pair);
    if (mine.length === 0) continue;
    const theirs = moves(passage, pair);
    for (const a of mine) {
      const thing = a.of.filter((w) => !LOOSE.has(w));
      if (a.loose || thing.length === 0) continue;
      // The noun itself, and every word that says which: "hit ratio" is not "miss ratio".
      const same = theirs.filter((b) => b.of.includes(thing.at(-1)!) && share(thing, new Set(named(b.sentence))) === 1 && (b.dir === a.dir || thing.includes(b.of.at(-1)!)));
      // Another year's rise is no answer to this one's fall.
      if (years(claim).some((y) => same.some((b) => years(b.sentence).length > 0 && !years(b.sentence).includes(y)))) continue;
      if (same.length === 0 || same.some((b) => b.loose || b.dir === a.dir)) continue;
      // Every word of the claim the passage has is in that statement: "in the south" is then not elsewhere, with its own way.
      const words = said.filter((w) => !named(a.word).includes(w));
      const about = same.find((b) => {
        const there = new Set(named(b.statement));
        return share(words, there) >= 0.6 && words.every((w) => there.has(w) || !all.has(w));
      });
      if (about) return `${a.word} (${about.word})`;
    }
  }
  return null;
}

/** Said of one thing beside another: the first is ahead, or behind. The key is what they are compared in. */
const COMPARISONS: ReadonlyArray<readonly [key: string, ahead: RegExp, behind: RegExp]> = [
  ["good", /\b(?:better(?:\s+(?:suited|off))?|superior|outperform(?:s|ed)?|beats?(?!\s+per))\b|优于|好于|胜过|强于|领先于?/gi, /\b(?:worse(?:\s+(?:suited|off))?|inferior|underperform(?:s|ed)?|lags?|trails?)\b|劣于|逊于|略逊|不如|不及|差于|落后于?/gi],
  ["fast", /\bfaster\b|快于/gi, /\bslower\b|慢于/gi],
  ["high", /\bhigher\b|高于/gi, /\blower\b(?!\s+\w+\s+(?:to|by))|低于/gi],
  ["large", /\blarger\b|大于/gi, /\bsmaller\b|小于/gi],
  ["long", /\blonger\b(?!\s*,)|长于/gi, /\bshorter\b|短于/gi],
  ["", /\bmore\s+(?!than\b)([a-z]{4,})\b/gi, /\bless\s+(?!than\b)([a-z]{4,})\b/gi],
];
interface Compared {
  key: string;
  dir: 1 | -1;
  word: string;
  left: string[];
  right: string[];
  /** What the one has more or less of: "higher incomes than". */
  measure: string[];
  sentence: string;
}
/** Names both languages write the same, or words of one. */
function comparisons(text: string): Compared[] {
  return text.split(SENTENCE).flatMap((sentence) => {
    if (DENIED.test(sentence.replace(/不如|不及/g, ""))) return [];
    return COMPARISONS.flatMap(([key, ahead, behind]) =>
      ([[ahead, 1], [behind, -1]] as const).flatMap(([re, dir]) =>
        [...sentence.matchAll(re)].map((m): Compared => {
          const [head, tail] = [sentence.slice(0, m.index), sentence.slice(m.index + m[0].length)];
          const than = /\bthan\s+(.*)/i.exec(tail)?.[1] ?? (/\b(?:out|under)perform|beat|lag|trail/i.test(m[0]) || CJK.test(m[0]) ? tail : /\bto\s+(.*)/i.exec(tail)?.[1] ?? "");
          const lead = head.split(/[,，]/).filter((x) => named(x).length > 0);
          return {
            key: key || stem(m[1]!.toLowerCase()),
            dir,
            word: m[0],
            left: named((lead.at(-1) ?? "").replace(/^\s*(?:on|in|for|at|under|with)\s+(?:the\s+)?[\w-]+(?:\s+and\s+[\w-]+)?\s*$/i, "")),
            right: named(than.split(/[,，]|\s(?:by|on|in|at|for|with|when|which|while|and|but)\s|\d/i)[0]!),
            measure: CJK.test(m[0]) || key === "good" ? [] : named(tail.split(/[,，]|\s(?:than|by|on|in|at|for|with|when|which|while|and|but|to)\s|\d/i)[0]!),
            sentence,
          };
        }),
      ),
    );
  });
}

/** One thing ahead of the other where the passage has it behind, or the two of them changed over. */
function otherRank(claim: string, passage: string): string | null {
  if (DENIED.test(claim.replace(/不如|不及/g, ""))) return null;
  const across = CJK.test(claim) !== CJK.test(passage);
  const theirs = comparisons(passage);
  if (theirs.length === 0) return null;
  for (const a of comparisons(claim)) {
    const meets = (x: readonly string[], y: readonly string[]) => x.some((w) => y.includes(w) && !LOOSE.has(w));
    // One thing by one name: "monthly fee" and "setup fee" share a word, and are two things; so are "contract price" and "contract cost".
    const is = (x: readonly string[], y: readonly string[]) =>
      x.some((w, i) => {
        const j = y.indexOf(w);
        const alike = (p?: string, q?: string) => !p || !q || y.includes(p) || x.includes(q);
        return j >= 0 && !LOOSE.has(w) && alike(x[i - 1], y[j - 1]) && alike(x[i + 1], y[j + 1]);
      });
    const read = theirs.flatMap((b) => {
      if (b.key !== a.key) return [];
      const [x, y] = [a.measure.at(-1), b.measure.at(-1)];
      if ((x && ![...b.left, ...b.measure].includes(x)) || (y && ![...a.left, ...a.measure].includes(y))) return [];
      if (a.right.length === 0 || b.right.length === 0) return !across && is(a.left, b.left) && !meets(a.left, b.right) && !meets(b.left, a.right) ? [{ b, dir: b.dir }] : [];
      if (is(a.left, b.left) && is(a.right, b.right) && !meets(a.left, b.right)) return [{ b, dir: b.dir }];
      return is(a.left, b.right) && is(a.right, b.left) && !meets(a.left, b.left) ? [{ b, dir: -b.dir as 1 | -1 }] : [];
    });
    // "On KV …; on MIX …": the sentence that has the rest of the claim's words too.
    const rest = [...new Set(named(a.sentence))].filter((w) => !a.left.includes(w) && !a.right.includes(w) && !named(a.word).includes(w));
    const fit = read.map((r) => rest.filter((w) => named(r.b.sentence).includes(w)).length);
    const most = Math.max(0, ...fit);
    const here = read.filter((_, i) => fit[i] === most);
    // What narrows the claim ("on the rare classes") is in the passage's sentence, or nothing is said.
    const enough = here.some((r) => a.right.length === 0 || r.b.right.length === 0) ? most === rest.length : most * 2 >= rest.length || across;
    if (here.length > 0 && enough && here.every((r) => r.dir === -a.dir)) return `${a.word} (${here[0]!.b.word})`;
  }
  return null;
}

const INSIDE = /\b(?:includ(?:es?|ed|ing)|covers?|contains?|comprises?)\b|包含|包括|涵盖|含有?(?![量义糊])/gi;
const OUTSIDE = /\bexclud(?:es?|ing)\b|\b(?:do|does|did|shall|will)\s+not\s+(?:include|cover|contain)\b|\bnot\s+includ(?:e|ing)\b|不包含|不包括|不涵盖|不含/gi;
const LIST_ENDS = /\bbut\b|\bexcept\b|\bexclud|\binclud|\bnot\b|但|除外|不包|不含|包含|包括|[。；;!?\n]|\.(?=\s|$)/i;

const ASIDE = /[。；;!?！？\n，,]|\.(?=\s|$)|\b(?:and|but|while|whereas|though|although)\b|但|而/i;

interface Part {
  out: boolean;
  list: string;
  /** What it is said of: the words before it, or the one before's when it has none of its own ("It excludes …"). */
  of: string[];
}

/** What a text says is part of a thing, and what is not. */
function parts(text: string): Part[] {
  const masked = text.replace(OUTSIDE, (m) => "\u0001".repeat(m.length));
  const found = [
    ...[...text.matchAll(OUTSIDE)].map((m) => ({ m, out: true })),
    ...[...masked.matchAll(INSIDE)].map((m) => ({ m, out: false })),
  ].sort((a, b) => a.m.index - b.m.index);
  let of: string[] = [];
  let from = 0;
  return found.map(({ m, out }) => {
    const head = text.slice(from, m.index).split(ASIDE).at(-1)!;
    const own = named(head).filter((w) => !LOOSE.has(w));
    from = m.index + m[0].length;
    if (own.length > 0) of = own;
    return { out: out !== NOT.test(head), list: text.slice(from).split(LIST_ENDS)[0]!, of };
  });
}

/** Left out where the passage puts it in, or in where it leaves it out. */
function otherPart(claim: string, passage: string): string | null {
  if (CJK.test(claim) !== CJK.test(passage)) return null;
  const out = new RegExp(OUTSIDE.source, "i").exec(claim);
  const inn = out ? null : new RegExp(INSIDE.source, "i").exec(claim);
  const passive = /^(.*?)\s(?:is|are)\s+(not\s+)?(?:included|covered|excluded)\b/i.exec(claim);
  const m = out ?? inn;
  let thing: string[];
  let left: boolean;
  if (m && !passive) {
    if (inn ? DENIED.test(claim) : NOT.test(claim.slice(0, m.index))) return null;
    thing = named(claim.slice(m.index + m[0].length).split(/[,，、。；;]|\s(?:and|or|such\s+as|in|for|from|when|if)\s|[和与及]|\.(?=\s|$)/i)[0]!);
    left = Boolean(out);
  } else if (passive) {
    thing = named(passive[1]!);
    left = Boolean(passive[2]) !== /excluded/i.test(passive[0]);
  } else return null;
  if (thing.length === 0 || thing.length > 6) return null;
  // Of the same thing: "the fee includes", "the monthly fee"; the setup fee is another.
  const owner = named(m && !passive ? claim.slice(0, m.index) : claim.slice(passive![0].length)).filter((w) => !LOOSE.has(w));
  const same = (of: string[]) => owner.length === 0 || of.length === 0 || share(owner, new Set(of)) === 1 || share(of, new Set(owner)) === 1;
  const said = parts(passage);
  // The thing whole: "patients with diabetes" left out does not leave out the patients.
  const has = (list: string) =>
    list.split(/[\n,，、]|\s(?:and|or)\s|[和与及]|\s(?:such\s+as|including)\s/i).some((l) => share(thing, new Set(named(l))) === 1 && share(named(l), new Set(thing)) === 1);
  if (!said.some((p) => p.out !== left && same(p.of) && has(p.list))) return null;
  if (said.some((p) => p.out === left && share(thing, new Set(named(p.list))) > 0)) return null;
  return passive?.[0].trim().split(/\s+/).slice(-3).join(" ") ?? m![0];
}

const PREVAILS = /以([^，。；;以]{1,20}?)为准|([A-Za-z][\w\s'’-]{1,60}?)\s+(?:(?:shall|will|would)\s+)?(?:prevails?|controls?|governs?|takes?\s+(?:precedence|priority))\b/gi;
/** Which of two documents goes first: "the Schedule prevails over these Terms". */
function otherFirst(claim: string, passage: string): string | null {
  if (CJK.test(claim) !== CJK.test(passage)) return null;
  const winners = (text: string) =>
    text.split(SENTENCE).flatMap((clause) =>
      [...clause.matchAll(PREVAILS)].filter((m) => !(/\b(?:not|no|never|nor|neither)\b/i.test(m[0]) || /(?:不|不得|不应|并非|而非)$/.test(clause.slice(0, m.index)))).map((m) => {
        const won = (m[1] ?? m[2]!.split(/\b(?:conflict|inconsistency|discrepancy|and|where|if|then)\b/i).at(-1)!).replace(/^.*[本该此]|《|》/g, "").trim();
        return { won, names: CJK.test(won) ? [won] : named(won), rest: clause.slice(0, m.index) + " " + clause.slice(m.index + m[0].length), word: m[0].trim() };
      }),
    );
  if (!/为准|conflict|inconsisten|discrepan|differ|preced|priorit|prevail/i.test(`${claim} ${passage}`)) return null;
  const theirs = winners(passage);
  for (const a of winners(claim)) {
    if (a.names.length === 0) continue;
    const is = (w: { won: string; names: string[] }) => (CJK.test(a.won) ? w.won.includes(a.won) || a.won.includes(w.won) : w.names.some((x) => a.names.includes(x)));
    if (theirs.some(is)) continue;
    const lost = theirs.find((b) => (CJK.test(a.won) ? b.rest.includes(a.won) : share(a.names, new Set(named(b.rest))) === 1));
    if (lost) return `${CJK.test(a.won) ? a.word : a.names.join(" ")} (${lost.word})`;
  }
  return null;
}

/** A middle value and an average are two figures: one said of the other's. */
function otherMiddle(claim: string, passage: string): string | null {
  const MIDDLE = /\bmedian\b|\bp50\b|中位/i;
  const MEAN = /(?<!\bwe\s)(?<!\bthey\s)\bmean\b(?!\s+(?:that|the|a|to)\b)|\baverage[sd]?\b|平均|均值/i;
  // What each is the middle or the mean of: "median latency", "the cost averages".
  const of = (text: string, re: RegExp) => {
    const m = re.exec(text)!;
    const rest = WAYS.flat().reduce((t, way) => t.replace(way, ","), text.slice(m.index + m[0].length).replace(/^[值数]/, ""));
    const [head, tail] = [text.slice(0, m.index), rest.split(/\b(?:is|are|was|were|be|been|has|had|of\s+\d|at|by|in|on|for|from|to)\b|[\d,，]|[为是达由从降升]/i)[0]!];
    return named(named(tail).length > 0 ? tail : head).filter((w) => !LOOSE.has(w));
  };
  const figures = quantities(claim);
  for (const [mine, theirs] of [[MIDDLE, MEAN], [MEAN, MIDDLE]] as const) {
    const said = mine.exec(claim)?.[0];
    if (!said || theirs.test(claim) || mine.test(passage)) continue;
    const thing = of(claim, mine);
    const alike = (c: string) => {
      const other = of(c, theirs);
      return CJK.test(claim) !== CJK.test(c) || thing.length === 0 || other.length === 0 || share(thing, new Set(other)) === 1 || share(other, new Set(thing)) === 1;
    };
    const clause = passage.split(SENTENCE).find((c) => theirs.test(c) && !NOT.test(c) && alike(c) && (figures.length > 0 ? figures.some((q) => statedIn(q, quantities(c))) : named(claim).filter((w) => !LOOSE.has(w) && named(c).includes(w)).length >= 2));
    if (clause) return `${said} (${theirs.exec(clause)![0]})`;
  }
  return null;
}

const CAP = /(?:\b(?:at\s+most|up\s+to|within|(?<!\b(?:no|not|be)\s)(?:under|below|(?:less|fewer|lower|shorter|smaller)\s+than)|(?:not|never|no|cannot)\s+(?:be\s+)?(?:(?:more|greater|higher|longer|larger|later|wider|over|above)(?:\s+than)?|exceed(?:s|ed|ing)?)|(?:not|never)\s+(?:[a-z]+\s+){1,4}exceed)|不得?(?:超过|高于|大于|多于|长于)|未超过|不到|不足|(?<!不得?)(?:低于|小于|少于|短于)|至多|最多)\s*(?:the\s+|a\s+|约|[$€£¥])?$/i;
const FLOOR = /(?:\b(?:at\s+least|over|above|exceed(?:s|ed|ing)?|in\s+excess\s+of|(?:more|greater|higher|longer|larger)\s+than|(?:not|never|no)\s+(?:be\s+)?(?:(?:less|fewer|lower|shorter|smaller|under|below)(?:\s+than)?))|不得?(?:低于|小于|少于|短于)|超过了?|高于|大于|多于|长于|至少)\s*(?:the\s+|a\s+|约|[$€£¥])?$/i;
/** "No delay was shorter than": the limit the other way about. */
const NONE_IS = /\b(?:no|none|neither)\s+(?!(?:more|less|fewer|greater|higher|lower|longer|shorter|larger|smaller|later)\b)(?:[\w-]+\s+){1,5}?(?:exceed(?:s|ed|ing)?|(?:more|less|fewer|greater|higher|lower|longer|shorter|larger|smaller)\s+than|over|above|under|below)\s*(?:the\s+|a\s+|[$€£¥])?$/i;
const LIMIT = /\b(?:not|never|no|cannot)\b[^,;.]*$|at\s+(?:most|least)\s*$|不得?(?:超过|高于|低于|少于)\s*$|至[多少]\s*$/i;
const PREDICATE = /\b(?:is|are|was|were|be|been|has|have|had|shall|must|will|can|may|should|lasts?|takes?|took|stay(?:s|ed)?|remain(?:s|ed)?|keep|kept|costs?|amounts?|reach(?:es|ed)?|exceed\w*|requires?|needs?|runs?|holds?|weighs?|measures?|limited|capped)\b[^,;.]{0,40}$/i;
/** Words that turn a limit about: what is refused below 18 is allowed from 18 on. */
const TURNS = /\b(?:reject\w*|invalid|void|fail\w*|avoid|prohibit\w*|forbid\w*|damag\w*|exempt\w*|trigger\w*|except|unless|may\s+not|must\s+not\s+(?!exceed)|not\s+allowed)\b|禁|无效|拒|避免|免|除外|触发/i;
const CASE = /\b(?:if|when|whenever|unless|where|once|who|whose|with|for|only)\b|如|若|当|时(?!间|长|效)|的，|者/i;

/** Over the figure where the passage stays under it: "never exceeded 0.3" and "at least 0.3". */
function otherSideOfLimit(claim: string, passage: string): string | null {
  if (CASE.test(claim) || TURNS.test(claim) || /\bnot\s+(?:the\s+case|true)\b|并非/i.test(passage)) return null;
  const [mine, theirs] = [prepareText(claim), prepareText(passage)];
  const side = (text: string, q: Quantity) => {
    // "No later than 30 days before" is a notice of 30 days at least: `boundDirectionMismatch` reads those.
    if (/^[^,.;，。；]{0,24}?(?:\b(?:before|prior|preceding|in\s+advance)\b|前)/i.test(text.slice(q.end))) return 0;
    // "Persons under 18 may not": the figure says who, and the sentence something else of them.
    if (/^[^，。；]{0,6}的/.test(text.slice(q.end))) return 0;
    const head = text.slice(Math.max(0, q.start! - 48), q.start);
    if (!CJK.test(head) && !PREDICATE.test(head)) return 0;
    const way = CAP.test(head) ? -1 : FLOOR.test(head) ? 1 : 0;
    return NONE_IS.test(head) ? -way : way;
  };
  const there = quantities(passage).filter((q) => q.start !== undefined);
  for (const q of quantities(claim)) {
    const way = q.start === undefined ? 0 : side(mine, q);
    if (way === 0) continue;
    const same = there.filter((p) => statedIn(q, [p]));
    if (same.length === 0 || same.some((p) => side(theirs, p) !== -way)) continue;
    const around = (p: Quantity) => {
      const from = Math.max(...["。", "；", ";", ". ", "\n"].map((s) => theirs.lastIndexOf(s, p.start! - 1))) + 1;
      return theirs.slice(from, p.end! + 40);
    };
    // The passage sets a limit: nothing it speaks of is past it, in whatever language the claim is.
    const limit = same.length === 1 && LIMIT.test(theirs.slice(Math.max(0, same[0]!.start! - 48), same[0]!.start));
    const about = named(mine.replace(q.text, " "));
    if (CJK.test(claim) !== CJK.test(passage) ? limit : same.some((p) => !CASE.test(theirs.slice(Math.max(0, p.start! - 60), p.start)) && !TURNS.test(around(p)) && share(about, new Set(named(around(p)))) >= 0.6)) return `${q.text} (the other way)`;
  }
  return null;
}

/** 不因汇率变化而调整 and 可随汇率变化而调整: what changes it, and what does not. */
function otherCause(claim: string, passage: string): string | null {
  if (!CJK.test(claim) || DENIED.test(claim)) return null;
  const m = /(?:因|随)([^，。；]{2,20}?)(?:而|(?:变化|变动)后?)(调整|变化|变动|改变|增减|免除|减免)/.exec(claim);
  if (!m) return null;
  const denied = [...passage.matchAll(/不(?:因|随)([^。；]{2,60}?)而?(调整|变化|变动|改变|增减|免除|减免)(?=[^一-鿿]|$)/g)].find((p) => p[2] === m[2] && !/(?:并非|不是)$/.test(passage.slice(0, p.index)));
  const cause = named(m[1]!);
  // What it is that changes: the contract price, or the service fee.
  const [mine, theirs] = [claim.slice(0, m.index), passage.slice(0, denied?.index ?? 0).split(SENTENCE).at(-1)!].map(named) as [string[], string[]];
  if (mine.length > 0 && theirs.length > 0 && share(mine, new Set(theirs)) < 1 && share(theirs, new Set(mine)) < 1) return null;
  return denied && cause.length > 0 && share(cause, new Set(named(denied[1]!))) >= 0.6 ? m[0] : null;
}

/** Given to one side alone where the passage gives it to either. */
function oneSideAlone(claim: string, passage: string): string | null {
  const m = /(?:只有|仅)(?!有)([^，。；]{1,8}?)(?:可以|可|有权|能|方可(?!以)|才)|\bonly\s+(?:the\s+)?([a-z]+)\s+(?:may|can|has|is\s+entitled)\b/i.exec(claim);
  if (!m || CJK.test(claim) !== CJK.test(passage)) return null;
  const about = named(claim.replace(m[0], " "));
  const either = passage.split(SENTENCE).find((s) => /任何?一方|双方均|各方均|\b(?:either|each|any)\s+party\b/i.test(s) && !DENIED.test(s.split(/[，,]/).find((x) => /一方|双方|各方|party/i.test(x)) ?? "") && share(about, new Set(named(s))) >= (CJK.test(s) ? 0.6 : 1));
  return either ? m[0] : null;
}

const STEADY = /\b(?:unchanged|unaffected|not\s+(?:\w+\s+)?(?:affected|changed?|altered))\b|(?:保持|维持|基本)?不变|未变|没有(?:明显)?变化|不受影响|(?:未|没有?)受(?:到)?(?:明显)?影响/i;
/** Said to move where the passage says it stayed as it was. */
function notSteady(claim: string, passage: string): string | null {
  if (CJK.test(claim) !== CJK.test(passage) || DENIED.test(claim)) return null;
  const changed = /\bchanged\b|变化|变动/i.exec(claim);
  const mine = [...moves(claim, WAYS[0]!), ...moves(claim, WAYS[1]!), ...(changed ? [{ word: changed[0], of: named(claim.slice(0, changed.index)), loose: false }] : [])];
  for (const a of mine) {
    const thing = a.of.filter((w) => !LOOSE.has(w));
    if (a.loose || thing.length === 0) continue;
    for (const part of passage.split(/[。；;!?！？\n，,]|\.(?=\s|$)|\s(?:and|but|while|whereas)\s/)) {
      const m = STEADY.exec(part);
      const of = m && named(part.slice(0, m.index));
      if (of && !NOT.test(part.slice(0, m.index)) && of.includes(thing.at(-1)!) && share(thing, new Set(of)) === 1 && years(claim).every((y) => passage.includes(y)) && moves(passage, WAYS[0]!).every((b) => !b.of.includes(thing.at(-1)!))) return `${a.word} (${m[0]})`;
    }
  }
  return null;
}

const TIMES = /\b(\d+|once(?=\s+(?:a|an|per|every|each|daily|weekly|monthly|yearly)\b)|twice|three|four|five|six|seven|eight|nine|ten)(?:\s+times)?\b(?:(?<=times)|(?<=once)|(?<=twice))(?!\s+(?:as|the|more|higher|larger|faster|greater|longer|lower|smaller|less))/gi;
/** "run three times" where the passage says five. */
function otherTimes(claim: string, passage: string): string | null {
  if (CASE.test(claim) || DENIED.test(claim)) return null;
  const count = (w: string) => (/^\d/.test(w) ? Number(w) : ["", "once", "twice", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].indexOf(w.toLowerCase()));
  const [said] = [...claim.matchAll(TIMES)];
  if (!said) return null;
  const there = passage.split(SENTENCE).flatMap((s) => [...s.matchAll(TIMES)].map((m) => ({ n: count(m[1]!), s, word: m[0] })));
  const about = named(claim.replace(said[0], " ")).filter((w) => w !== "time");
  return there.length > 0 && there.every((t) => !NOT.test(t.s) && t.n !== count(said[1]!) && about.length >= 2 && share(about, new Set(named(t.s))) === 1) ? `${said[0]} (${there[0]!.word})` : null;
}

const SPAN = /(?<![一二三四\d])(年度|季度|月度)([一-鿿]{2})|同一(?:个)?(年度|季度|月|日)(?=[一-鿿]{2})/g;
/** 月度开机率 where the passage sets 年度开机率. */
function otherSpan(claim: string, passage: string): string | null {
  const spans = (text: string) => [...text.matchAll(SPAN)].filter((m) => !/(?:并非|不是|不按|不以)[^，。；]*$/.test(text.slice(0, m.index))).map((m) => ({ span: (m[1] ?? m[3])!, of: m[2] ?? "同一", word: m[0], figures: quantities(text.slice(m.index).split(SENTENCE)[0]!) }));
  const theirs = spans(passage);
  for (const a of spans(claim)) {
    // 季度考核占40% beside 年度考核占60%: each has its own.
    const same = theirs.filter((b) => b.of === a.of && (a.figures.length === 0 || b.figures.length === 0 || a.figures.some((q) => statedIn(q, b.figures))));
    if (same.length > 0 && same.every((b) => b.span !== a.span) && !passage.includes(a.word)) return `${a.word} (${same[0]!.word})`;
  }
  return null;
}

/** When and where a text speaks of: its years, its quarters, its places. */
const SETTINGS: ReadonlyArray<(text: string) => string[]> = [
  (t) => t.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/g) ?? [],
  (t) => t.match(/\bQ[1-4]\b|[一二三四]季度/g) ?? [],
  (t) => [...t.matchAll(/\b(?:in|at|on|for|across|within|among)\s+(?:the\s+)?([a-z][\w-]+)|在([一-鿿]{2,6}?)(?=[，,]|地区|市场|境内)|([一-鿿]{2})(?:地区|市场|境内)/gi)].map((m) => (m[1] ?? m[2] ?? m[3])!.toLowerCase()).filter((w) => !FILLER.has(w)),
];

/** The passage without what it says of another year or place than the claim's, where it has the claim's too (56.0). */
function ofSameSetting(claim: string, passage: string): string {
  return SETTINGS.reduce((text, setting) => {
    const mine = setting(claim);
    if (mine.length === 0) return text;
    const has = (part: string) => mine.some((w) => part.toLowerCase().includes(w.toLowerCase()));
    if (!has(text)) return text;
    return text
      .split(/(?<=[。；;!?！？\n])|(?<=\.)(?=\s|$)/)
      .map((sentence) => {
        if (!has(sentence)) return setting(sentence).length > 0 ? "" : sentence;
        // "Unchanged in 2023, but better in 2024": each part by its own, or by the one before.
        let other = false;
        return sentence
          .split(/(?<=[，,])|(?=\s(?:but|while|whereas|and)\s)|(?=但|而)/)
          .filter((part) => {
            if (has(part)) other = false;
            else if (setting(part).length > 0) other = true;
            return !other;
          })
          .join("");
      })
      .join("");
  }, passage);
}

const CONDITION = /\b(?:if|when|with|without|under|unless|during|once)\s+([^,;.]+)|(?:若|如果|当)([^，。；]{2,12})|([^，。；但而]{2,12}?)(?:时(?!间|长|效)|的?情况下)/i;
const ONLY_IF = /\b(?:if|when|unless|once)\b|若|如果|当(?=[^，。；]{2,})|时(?!间|长|效)|情况下/i;
/** The passage without what it says under another condition than the claim's, where it has the claim's too (56.0); a claim without one is of what holds without. */
function underSameCondition(claim: string, passage: string): string {
  const m = CONDITION.exec(claim);
  const mine = m ? named((m[1] ?? m[2] ?? m[3])!) : [];
  const words = named(claim);
  const plain = mine.length === 0 && !ONLY_IF.test(claim);
  const meets = (part: string) => (plain ? !ONLY_IF.test(part) && share(words, new Set(named(part))) >= 0.6 : mine.length > 0 && share(mine, new Set(named(part))) === 1);
  const other = (part: string) => (plain ? ONLY_IF : CONDITION).test(part);
  // "With caching …, but if it is off …": a part for each.
  const sentences = passage
    .split(/(?<=[。；;!?！？\n])|(?<=\.)(?=\s|$)/)
    .map((x) => x.split(/(?=\s(?:but|while|whereas|although|though|unless|and\s+(?:if|when|with|without|under|unless|during|once))\s)|(?=但|而(?!且))/i));
  if (!sentences.flat().some(meets)) return passage;
  return sentences.map((parts) => parts.filter((part) => meets(part) || !(other(part) || (!plain && parts.some(meets)))).join("")).join("");
}

/**
 * What `claim` says the other way round of the very thing `passage` speaks of, or null. A sentence nearer the claim's
 * own words that does not say the opposite is the one it was taken from: what another says is then of something else.
 */
export function everydayOpposite(claim: string, whole: string): string | null {
  const passage = underSameCondition(claim, ofSameSetting(claim, whole));
  const found = opposite(claim, passage);
  if (!found) return null;
  const words = named(claim);
  // "It excludes support": read with the sentence that says what it is.
  const sentences: string[] = [];
  for (const s of passage.split(SENTENCE)) {
    if (sentences.length > 0 && /^\s*(?:(?:it|they|this|these|those|that)\b|其|该|此|但|它)/i.test(s)) sentences.push(`${sentences.pop()!}, ${s}`);
    else if (named(s).length > 0) sentences.push(s);
  }
  const read = sentences.map((s) => ({ near: share(words, new Set(named(s))), against: opposite(claim, s) !== null }));
  const most = (against: boolean) => Math.max(0, ...read.filter((r) => r.against === against).map((r) => r.near));
  // As near as the other, and near enough to be what the claim says: no telling, and nothing said.
  return read.some((r) => r.against) && (most(false) > most(true) || (most(false) === most(true) && most(true) >= 0.6)) ? null : found;
}

function opposite(claim: string, passage: string): string | null {
  const more = otherSideOfLimit(claim, passage) ?? otherCause(claim, passage) ?? oneSideAlone(claim, passage) ?? otherSpan(claim, passage) ?? otherTimes(claim, passage) ?? notSteady(claim, passage);
  if (more) return more;
  return otherPart(claim, passage) ?? otherFirst(claim, passage) ?? otherRank(claim, passage) ?? otherMiddle(claim, passage) ?? otherWay(claim, passage);
}
