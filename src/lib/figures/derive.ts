/**
 * One step of arithmetic over the passage's figures (42.0, v43, v48): a total,
 * a difference, a growth rate, a share, an average, a multiple. Tried only
 * where the claim's own words announce that operation, and only over figures
 * whose label is about what the claim is about — trying every pair under every
 * operation found a "derivation" for a third of all wrong figures.
 */
import { CURRENCY_DIMS, DOWN_WORDS, DOWN_ZH, HEDGE_RE, NEUTRAL_CHANGE, UP_WORDS, UP_ZH, type Dimension } from "./lexicon";
import { movementOf, statementAround } from "./movement";
import { plainRate } from "./dates";
import { quantities, type Quantity } from "./read";

const SUM_RE = /\b(?:total(?:ing|ling|ed|led|s)?|combined|sum|altogether|aggregate|together)\b|合计|总计|共计|总共|相加|之和|总额|一共/i;
const DIFFERENCE_RE =
  /\b(?:net\s+(?:change|increase|decrease)|difference|delta|spread|gap|(?:higher|lower|more|less|fewer|longer|shorter|smaller|larger)\s+than)\b|差额|差距|相差|净增|净减|净额/i;
const CHANGE_RE = /\b(?:growth|yoy|year[- ]over[- ]year|qoq|quarter[- ]over[- ]quarter|change|delta)\b|同比|环比|增速|增幅|降幅|涨幅|跌幅/i;
const SHARE_RE = /\b(?:margin|share|proportion|accounted\s+for|made\s+up)\b|占比|比重|占|毛利率|净利率|利润率/i;
const RATIO_RE = /\b(?:ratio|percentage\s+of|%\s+of|represent(?:ed|s|ing)?)\b|比率|比例/i;
const AVERAGE_RE = /\b(?:average|mean)\b|平均|均值/i;
const PART_OF_RE = /\b(?:percent|%)\s+of\b/i;
const MULTIPLE_RE = /\b(?:times|multiple|fold|ratio|doubled|tripled|halved)\b|倍|比率/i;
const ANNUAL_RE = /\b(?:annual(?:ly)?|(?:per|a|each)\s+year|yearly)\b|每年|全年|年度|一年|年租/i;
/** A figure that would have been: arithmetic on the passage by its own words. */
const SUPPOSED_RE = /\b(?:would|without|excluding|before|after\s+adding)\b|剔除|扣除|若不|不计/i;

/** Function words, periods, scales: they label nothing. The words for a change are added from the lexicon. */
const PLAIN = new Set(
  (
    "a an the of in on at to from by for with and or as was were is are be been being has have had its it this that these those " +
    "than then which who whose per vs versus compared against over under about approximately around roughly nearly almost some all " +
    "each every both either our their his her we they us company group year years yearly annual annually month months quarter quarters " +
    "fiscal fy period periods prior previous last current next first second third fourth half h1 h2 q1 q2 q3 q4 metric metrics item " +
    "reached reach amounted amount amounts totaled totalled total totals totaling totalling combined sum altogether aggregate average mean " +
    "difference delta spread gap yoy qoq percent percentage point points pp pts bps basis share shares proportion ratio represented " +
    "represents representing accounted account accounts times multiple fold more less respectively stood came only just new end ended " +
    "million millions billion billions thousand thousands mn bn usd eur gbp dollar dollars euro euros rmb cny yuan value figure " +
    "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
    "while whereas also same other by when after before since during longer shorter larger smaller earlier later ago additional extra"
  ).split(" "),
);
const MOVED_RE = new RegExp(`^(?:${UP_WORDS}|${DOWN_WORDS}|${NEUTRAL_CHANGE}|up|down|higher|lower)$`, "i");
const PLAIN_ZH_RE = new RegExp(
  `${UP_ZH}|${DOWN_ZH}|变动|改善|同比|环比|合计|总计|共计|总共|总额|平均|均值|占比|比重|比例|比率|年度|本年|本期|报告期内?|上年同期|上年|去年|今年|同期|期间|金额|人民币|[万亿]?元|百分点|基点|达到?|约为?|分别|相比|实现|其中|以上|以下|差额|相差|[由从至到较比为是了的和与及而]`,
  "g",
);
/** Same measure, different word. */
const SYNONYM: Record<string, string> = {
  sale: "revenue", turnover: "revenue", income: "profit", earning: "profit", expense: "cost", expenditure: "cost", spending: "cost",
  营收: "revenue", 收入: "revenue", 销售: "revenue", 利润: "profit", 净利: "profit", 毛利: "profit", 成本: "cost", 费用: "cost", 亏损: "loss",
};
const MEASURES = new Set(
  (
    "revenue cost profit margin tax price fee rate debt cash asset liability equity dividend interest salary wage rent deposit " +
    "capex ebitda ebit ep r&d sg&a headcount employee unit volume payment penalty premium loss saving budget spend " +
    "税费 现金 资产 负债 股息 利息 租金 押金 价格 费率"
  ).split(" "),
);
const WHOLES = ["revenue", "total", "合计", "总计", "总额"];
const SHARE_WORDS = new Set(["margin", "利率", "润率", "毛利率", "净利率", "利润率"]);

function stem(word: string): string {
  let s = word.toLowerCase().replace(/['’]s$/, "");
  if (s.length > 4 && s.endsWith("ies")) s = `${s.slice(0, -3)}y`;
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  return SYNONYM[s] ?? s;
}

/** What `text` is about: Latin words stemmed, Chinese in pairs of characters, without the words that say how it moved. */
function subjectWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const [w] of text.normalize("NFKC").replace(PLAIN_ZH_RE, " ").matchAll(/[A-Za-z][A-Za-z&'’]*|[一-鿿]+/g)) {
    if (/[一-鿿]/.test(w)) {
      for (let i = 0; i + 1 < w.length; i += 1) {
        const pair = w.slice(i, i + 2);
        out.add(pair);
        if (SYNONYM[pair]) out.add(SYNONYM[pair]!);
        if (pair === "净利" || pair === "净亏") out.add("net");
        if (pair === "毛利") out.add("gross");
      }
      continue;
    }
    const s = stem(w);
    // Single letters are item names (`Fee A`), not what is measured.
    if (s.length >= 2 && !PLAIN.has(s) && !PLAIN.has(w.toLowerCase()) && !MOVED_RE.test(w)) out.add(s);
  }
  return out;
}

const shared = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].filter((w) => b.has(w)).length;
/** How well a label names a subject: by the words they share, less a little for every other measure it names. */
const labelScore = (label: ReadonlySet<string>, subject: ReadonlySet<string>) => {
  const n = shared(label, subject);
  return n === 0 ? 0 : n * 10 - [...label].filter((w) => !subject.has(w) && MEASURES.has(w)).length;
};

const SENTENCE_END_RE = /[!?。！？\n]|\.(?=\s|$)/g;
const YEAR_RE = /(?<![\d.,])((?:19|20)\d{2})(?![\d.,]\d|\d)/g;
const YEAR_AFTER_RE = /^\s*(?:(?:in|for|during|of)\s+)?[(,]?\s*(?:the\s+)?(?:(?:fiscal|financial|calendar)\s+)?(?:year\s+)?(?:FY\s*)?((?:19|20)\d{2})(?!\d)/i;
/** Marks the earlier of two figures: "from $100M", "compared with", 上年. */
const PRIOR_BEFORE_RE = /(?:\b(?:from|versus|vs\.?|compared\s+(?:with|to)|prior|previous|last)\b|上年|去年|上期|由|从|较)[^,;，；。]*$/i;
const PRIOR_AFTER_RE = /^[^,;，；。\d]{0,24}?(?:\b(?:a\s+year\s+(?:earlier|ago|before)|last\s+year|(?:prior|previous)\s+(?:year|period|quarter))\b|上年|去年)/i;

interface Operand {
  q: Quantity;
  label: Set<string>;
  year: number | null;
  prior: boolean;
  order: number;
  sentence: number;
}

/**
 * The passage's figures as operands. A figure's label is the text since the
 * figure before it in its sentence, or that figure's label when the text names
 * nothing (`; 2025`, ` and `). Its year is the one right after it or the last
 * in its label — never another sentence's, nor one of a header run of years.
 */
function operands(text: string, ctx: readonly Quantity[]): { ops: Operand[]; newestFirst: boolean } {
  const ends = [...text.matchAll(SENTENCE_END_RE)].map((m) => m.index!);
  const sentenceAt = (pos: number) => ends.filter((e) => e < pos).length;
  const years = [...text.matchAll(YEAR_RE)].map((m) => ({ at: m.index!, end: m.index! + 4, y: Number(m[1]) }));
  const header = new Set<number>();
  let newestFirst = false;
  years.forEach((a, k) => {
    const b = years[k + 1];
    if (!b || !/^[\s|]*(?:FY\s*)?$/i.test(text.slice(a.end, b.at))) return;
    header.add(a.at).add(b.at);
    if (a.y > b.y) newestFirst = true;
  });
  const placed = ctx
    .filter((c) => c.start !== undefined && c.dimension !== "date" && c.dimension !== "clock" && c.dimension !== "quarter")
    .sort((a, b) => a.start! - b.start! || (a.dimension === null ? -1 : 1));
  const ops: Operand[] = [];
  const seen = new Set<string>();
  let label = new Set<string>();
  let from = 0;
  let prevEnd = 0;
  for (const c of placed) {
    const at = c.start!;
    // A year, or a digit glued to a letter (`H1`, `FY24`), names a period or an item.
    if ((c.kind === "" && /^(?:19|20)\d{2}$/.test(c.text.trim())) || /[A-Za-z]/.test(text[at - 1] ?? "")) continue;
    const key = `${c.kind}|${c.dimension ?? ""}|${c.base}|${at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ops.at(-1)?.order !== at) {
      from = Math.max(Math.min(prevEnd, at), (ends.filter((e) => e < at).at(-1) ?? -1) + 1);
      const own = subjectWords(text.slice(from, at).replace(/\d[\d,.]*/g, " "));
      if (own.size > 0) label = own;
      prevEnd = Math.max(prevEnd, c.end!);
    }
    const after = YEAR_AFTER_RE.exec(text.slice(c.end!, c.end! + 32));
    const trailing = after && !header.has(c.end! + after[0].length - 4) ? Number(after[1]) : null;
    const leading = years.filter((y) => y.at >= from && y.end <= at && !header.has(y.at)).at(-1)?.y ?? null;
    ops.push({
      q: c,
      label,
      year: trailing ?? leading,
      prior: PRIOR_BEFORE_RE.test(text.slice(from, at)) || PRIOR_AFTER_RE.test(text.slice(c.end!, c.end! + 40)),
      order: at,
      sentence: sentenceAt(at),
    });
    if (ops.length >= 48) break;
  }
  return { ops, newestFirst };
}

function* pairs(list: readonly Operand[]): Generator<[Operand, Operand]> {
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) if (list[i]!.order !== list[j]!.order) yield [list[i]!, list[j]!];
  }
}
const fits = (a: Dimension, b: Dimension) => a === b || a === null || b === null;

/** Whether `q` follows from the passage's figures by the arithmetic its own words announce. */
export function statedAsDerived(q: Quantity, claimText: string, ctx: readonly Quantity[], ctxText: string): boolean {
  if (q.dimension === "date" || q.dimension === "clock" || q.dimension === "quarter") return false;
  const { head, tail } = statementAround(claimText, q);
  const words = `${head} ${q.text} ${tail}`;
  const says = (re: RegExp) => re.test(words);
  const move = movementOf(claimText, q);
  const change = move.role === "change" || says(CHANGE_RE);
  const differs = says(DIFFERENCE_RE);
  const supposed = move.role === "from" || SUPPOSED_RE.test(claimText);
  const isPercent = q.kind === "%" && !q.points;
  const asked = [change, differs, supposed, says(SUM_RE), says(SHARE_RE), says(RATIO_RE), says(AVERAGE_RE), says(PART_OF_RE), says(MULTIPLE_RE), says(ANNUAL_RE)];
  if (!asked.some(Boolean)) return false;

  const target = q.kind === "%" ? q.value : q.base;
  const near = (x: number, y = target) =>
    Number.isFinite(x) && Math.abs(x - y) <= (q.kind === "%" ? Math.max(0.015 * Math.abs(y), 0.06) : Math.max(0.005 * Math.abs(y), 1e-6));
  /** A fall is written as a positive number, unless the claim signs it. */
  const moved = (delta: number) =>
    move.dir === 0 ? near(delta) || near(-delta) : move.dir > 0 ? delta > 0 && near(delta) : delta < 0 && (near(-delta) || near(delta));

  // "Annual rent comes to $54,000" of $4,500 a month. Compounded or capped, 1% a month is no 12% a year.
  if (says(ANNUAL_RE) && ctx.some((c) => c.per === "month" && c.kind === q.kind && fits(c.dimension, q.dimension) && near(c.base * 12) && (!isPercent || plainRate(c, ctxText)))) return true;

  const { ops, newestFirst } = operands(ctxText, ctx);
  if (ops.length < 2) return false;
  const plain = (s: string) => s.replace(/\d[\d,.]*/g, " ");
  let subject = subjectWords(plain(`${head} ${tail}`));
  if (subject.size === 0) subject = subjectWords(plain(claimText));
  if (subject.size === 0) return false;
  // A claim about one year computes from that year's figures; a change ends in it.
  const claimYears = new Set(quantities(claimText).filter((c) => c.kind === "" && /^(?:19|20)\d{2}$/.test(c.text.trim())).map((c) => c.value));
  const [year] = claimYears.size === 1 ? [...claimYears] : [null];
  const inYear = (o: Operand) => year === null || o.year === null || o.year === year;
  const best = (pool: readonly Operand[], about: ReadonlySet<string>) => {
    const scores = pool.map((o) => labelScore(o.label, about));
    const top = Math.max(0, ...scores);
    return top > 0 ? pool.filter((_, k) => scores[k] === top) : [];
  };
  const about = best(ops, subject);
  const sentences = new Set(about.map((o) => o.sentence));
  /** The other figures of a sentence that names the subject. */
  const beside = ops.filter((o) => sentences.has(o.sentence));
  // A claim in another language than its passage shares no word with any label.
  const foreign = /[一-鿿]/.test(claimText) !== /[一-鿿]/.test(ctxText);
  if (about.length === 0 && !foreign) return false;

  const value = (o: Operand) => (o.q.kind === "%" ? o.q.value : o.q.base);
  const alike = (a: Operand, b: Operand) => a.q.kind === b.q.kind && a.q.dimension === b.q.dimension && Boolean(a.q.points) === Boolean(b.q.points);
  /** Two figures in the claim's own unit; two percentages for a difference in points. */
  const inUnit = (a: Operand, b: Operand) =>
    alike(a, b) && a.q.kind === q.kind && fits(q.dimension, a.q.dimension) && (q.kind !== "%" || (Boolean(q.points) && !a.q.points));

  if (says(SUM_RE) || differs || supposed) {
    const pool = (foreign ? ops : beside).filter(inYear);
    for (const [a, b] of pairs(pool)) {
      if (!inUnit(a, b) && !(says(SUM_RE) && alike(a, b) && a.q.kind === q.kind && fits(q.dimension, a.q.dimension))) continue;
      if ((says(SUM_RE) || supposed) && near(value(a) + value(b))) return true;
      if ((differs || supposed) && (near(value(a) - value(b)) || near(value(b) - value(a)))) return true;
    }
    const parts = pool.filter((o) => o.q.kind === q.kind && fits(q.dimension, o.q.dimension) && value(o) > 0);
    if (says(SUM_RE) && parts.length >= 3 && parts.length <= 12) {
      for (const [a, b] of pairs(parts)) {
        if (alike(a, b) && parts.some((c) => c.order > b.order && alike(b, c) && near(value(a) + value(b) + value(c)))) return true;
      }
    }
  }

  if (says(AVERAGE_RE)) {
    for (const dimension of new Set(about.map((o) => o.q.dimension))) {
      const all = about.filter((o) => inYear(o) && o.q.kind === q.kind && o.q.dimension === dimension && fits(q.dimension, dimension));
      if (all.length >= 2 && near(all.reduce((s, o) => s + value(o), 0) / all.length)) return true;
    }
  }

  /** Earlier, then later: by their years, by the words that mark the earlier one, else as read. */
  const inOrder = (a: Operand, b: Operand): [Operand, Operand] => {
    if (a.year !== null && b.year !== null && a.year !== b.year) return a.year < b.year ? [a, b] : [b, a];
    const [x, y] = a.order <= b.order ? [a, b] : [b, a];
    if (x.prior !== y.prior) return x.prior ? [x, y] : [y, x];
    return newestFirst && a.year === null && b.year === null ? [y, x] : [x, y];
  };
  const changed = function* () {
    yield* pairs(foreign ? ops : about);
    if (!foreign) for (const [a, b] of pairs(beside)) if (a.sentence === b.sentence && (a.prior || b.prior)) yield [a, b] as [Operand, Operand];
  };
  for (const [a, b] of changed()) {
    const [then, now] = inOrder(a, b);
    if (!alike(a, b) || !inYear(now)) continue;
    if (change && inUnit(a, b) && moved(value(now) - value(then))) return true;
    if (isPercent && value(then) !== 0) {
      if (change && moved(((value(now) - value(then)) / Math.abs(value(then))) * 100)) return true;
      if (says(RATIO_RE) && !says(SHARE_RE) && near((value(now) / value(then)) * 100)) return true;
    }
  }

  if (isPercent && says(SHARE_RE)) {
    const wholes = new Set(WHOLES);
    const of = /\b(?:of|in)\s+(?:the\s+|total\s+|group\s+)?([A-Za-z][\w&'’-]*(?:\s+[A-Za-z][\w&'’-]*)?)/i.exec(words.slice(words.search(SHARE_RE)));
    if (of) for (const w of subjectWords(of[1]!)) wholes.add(w);
    const part = new Set([...subject].filter((w) => !wholes.has(w) && !SHARE_WORDS.has(w)));
    if (part.size === 0 && /\bmargin\b|利润率|净利率|毛利率/i.test(words)) part.add("profit");
    const amounts = ops.filter((o) => o.q.kind === "" && inYear(o));
    for (const a of best(amounts, part)) {
      for (const whole of amounts) {
        if (shared(whole.label, wholes) === 0 || whole.order === a.order || whole.q.dimension !== a.q.dimension) continue;
        if (whole.q.base !== 0 && Math.abs(a.q.base) <= Math.abs(whole.q.base) && near((a.q.base / whole.q.base) * 100)) return true;
      }
    }
  }
  return false;
}

/**
 * A growth rate the passage settles: it gives this one measure at two times and
 * nothing else, so a rate `statedAsDerived` could not get from them is wrong.
 */
export function changeMisworked(q: Quantity, claimText: string, ctx: readonly Quantity[], ctxText: string): boolean {
  if (q.kind !== "%" || q.points || movementOf(claimText, q).role !== "change") return false;
  const ops = operands(ctxText, ctx).ops;
  const [a, b] = ops;
  if (ops.length !== 2 || !a || !b || a.q.kind !== "" || a.q.dimension === null || a.q.dimension !== b.q.dimension) return false;
  return a.year !== null && b.year !== null && a.year !== b.year && shared(a.label, subjectWords(claimText)) > 0;
}

const REST_RE = /\b(?:rest|remaining|other|not|no|without|at\s+least|or\s+more|fail\w*|non)\b|其余|剩|余[下款]|尾款|另|未|不|没|以上|及以上|至少/i;
const BAND_RE = /满|未满|以上|以下|以内|不足|超过|\b(?:below|above|between|under|over|less\s+than|more\s+than|at\s+least)\b/i;
/** A case inside a band the passage sets: "worked 12 years" of 满10年不满20年, "99.5%" of 99.0% to 99.95%. */
function withinBand(q: Quantity, ctx: readonly Quantity[], text: string): boolean {
  const edges = ctx
    .filter((c) => c.start !== undefined && c.kind === q.kind && c.dimension === q.dimension && !c.per)
    .filter((c) => BAND_RE.test(text.slice(Math.max(0, c.start! - 12), c.start)) || BAND_RE.test(text.slice(c.end, c.end! + 5)))
    .map((c) => c.base);
  return edges.some((e) => e < q.base) && edges.some((e) => e > q.base);
}

const WORKED_RE =
  /\b(?:more|fewer|less|than|total|combined|sum|added|worse|better|about|average[sd]?|annual(?:ly)?|year|fold|times|difference|remaining|rest|equivalent|works?\s+out|percentage\s+points?|by)\b|多|高|低|快|慢|轻|重|少|差|共|计|占|倍|增|减|比|平均|每年|全年|一年|约|未|没有|相当于|上升|下降|剩|余/i;
/** What one step turns a single figure into: a year's worth of a month, the rest of a hundred, m/s as km/h. */
const FACTORS = [4, 1 / 4, 12, 1 / 12, 60, 1 / 60, 3600, 1 / 3600, 3.6, 1 / 3.6];
/** A discount as Chinese writes it: 八折 is eight tenths of the price, 85折 or 八五折 .85. */
const TENTHS_RE = /([一二两三四五六七八九])([一二三四五六七八九])?折|(?<![\d.])(\d(?:\.\d)?|\d{2})折/g;
/** 押二付一: so many months' rent held, and so many paid. */
const HELD_RE = /押([一二两三四五六]|\d)付([一二两三四五六]|\d{1,2})/g;
const digitOf = (c: string) => (/\d/.test(c) ? Number(c) : "零一二三四五六七八九".indexOf(c.replace("两", "二")));
/** What the passage's own words multiply an amount by, beside its figures. */
function multipliers(text: string): number[] {
  const tenths = [...text.matchAll(TENTHS_RE)].map((m) => (m[3] ? Number(m[3]) / (m[3].length === 2 ? 100 : 10) : digitOf(m[1]!) / 10 + (m[2] ? digitOf(m[2]) / 100 : 0)));
  const held = [...text.matchAll(HELD_RE)].map((m) => [digitOf(m[1]!), digitOf(m[2]!)] as const).flatMap(([a, b]) => [a, b, a + b]);
  return [...tenths, ...held];
}
/** Months, quarters or years the claim counts a regular amount for: "six months' rent" of so much a month. */
function periodsCounted(claimQs: readonly Quantity[], amount: Quantity, ctxText: string): Array<{ n: number; q: Quantity }> {
  if (!CURRENCY_DIMS.has(amount.dimension) && amount.dimension !== null) return [];
  const beside = ctxText.slice(Math.max(0, (amount.start ?? 0) - 24), (amount.end ?? 0) + 12);
  const months = amount.per === "month" || /每个?月|月[租供付薪费]|\bmonth(?:ly)?\b/i.test(beside) ? 1 : amount.per === "quarter" || /每季|\bquarter(?:ly)?\b/i.test(beside) ? 3 : amount.per === "year" || /每年|年[租费薪]|\b(?:annual(?:ly)?|yearly|year)\b/i.test(beside) ? 12 : 0;
  return months === 0 ? [] : claimQs.filter((q) => q.dimension === "month" && q.per === undefined && Number.isInteger(q.base / months) && q.base / months > 1).map((q) => ({ n: q.base / months, q }));
}

/** Whether `q` is the count in a sum of regular payments the claim makes, or what that sum comes to: "three months' rent is 24,000". */
export function paidFor(q: Quantity, claimQs: readonly Quantity[], ctx: readonly Quantity[], ctxText: string): boolean {
  return ctx.some((amount) => amount.kind === "" && amount.start !== undefined && periodsCounted(claimQs, amount, ctxText).some(({ n, q: count }) =>
    claimQs.some((sum) => sum.kind === "" && sum !== count && fits(sum.dimension, amount.dimension) && Math.abs(sum.base - n * amount.base) <= 1e-9 * sum.base && (sum.start === q.start || count.start === q.start))));
}

const RATE_AFTER = new Set<Quantity["per"]>(["second", "minute", "hour", "day", "week", "month", "quarter", "year"]);

/**
 * Whether a figure the passage does not state could be worked out from it in
 * one step, in a claim that does not say which. Such a figure is left open:
 * "120 did not return a valid form" of 1,500 sent and 1,380 valid is right,
 * and nothing here can read that it is.
 *
 * With enough figures some pair yields almost anything, so what counts is how
 * likely a hit is by chance: every result near the figure adds the share of
 * the neighbourhood its rounding covers, and past a limit a hit says nothing.
 */
export function workable(q: Quantity, claimText: string, ctx: readonly Quantity[], ctxText: string): boolean {
  if (q.dimension === "date" || q.dimension === "clock" || q.dimension === "quarter" || q.value === 0) return false;
  if (withinBand(q, ctx, ctxText)) return true;
  if (q.kind === "" && /^(?:19|20)\d{2}$/.test(q.text.trim())) return false;
  const seen = new Set<string>();
  const figures = ctx.filter((c) => {
    const key = `${c.kind}|${c.dimension}|${c.base}`;
    if (seen.has(key) || c.dimension === "date" || c.dimension === "clock" || c.dimension === "quarter" || c.value === 0) return false;
    seen.add(key);
    return true;
  });
  if (figures.length > 40) return false;
  const isYear = (c: Quantity) => c.kind === "" && c.value >= 1900 && c.value <= 2100 && /^(?:19|20)\d{2}$/.test(c.text.trim());
  const target = Math.abs(q.kind === "%" ? q.value : q.base);
  // A bare figure is in the claim's own unit: the row says 公斤 once.
  const perUnit = q.value === 0 ? 1 : q.base / q.value;
  const size = (c: Quantity) => (c.kind === "%" ? c.value : c.dimension === null && q.dimension !== null && c.base < 1e6 ? c.base * (CURRENCY_DIMS.has(q.dimension) ? 1 : perUnit) : c.base);
  const digits = /\d[\d,]*(?:\.\d+)?/.exec(q.text)?.[0].replace(/,/g, "") ?? "";
  const decimals = digits.split(".")[1]?.length ?? 0;
  const zeros = decimals > 0 ? 0 : (/0*$/.exec(digits)?.[0].length ?? 0);
  const step = digits && Number(digits) > 0 ? (target / Number(digits)) * 10 ** (zeros - decimals) : target / Math.max(1, Math.abs(q.value));
  const { head, tail } = statementAround(claimText, q);
  const says = WORKED_RE.test(`${head} ${tail}`);

  const results = new Set<number>();
  const give = (x: number) => {
    if (Number.isFinite(x) && x !== 0) results.add(Number(Math.abs(x).toPrecision(9)));
  };
  const sameUnit = (a: Quantity, b: Quantity) => a.kind === b.kind && a.dimension === b.dimension;
  const inClaimUnit = (c: Quantity) => c.kind === q.kind && fits(c.dimension, q.dimension);
  const amounts = figures.filter((c) => !isYear(c));
  const times = multipliers(ctxText);
  for (const c of amounts) {
    if (q.kind === "" && c.kind === "" && CURRENCY_DIMS.has(q.dimension) && fits(c.dimension, q.dimension) && !c.counted) for (const n of times) give(n * c.base);
    if (q.kind === "%" && c.kind === "%" && (REST_RE.test(`${head} ${tail}`) || /其余|剩余|\b(?:rest|remaind(?:er|ing)|balance)\b/i.test(ctxText))) give(100 - c.value);
    // A ratio's distance from one: a hazard ratio of 0.71 is 29% lower.
    if (q.kind === "%" && c.kind === "" && c.dimension === null && c.value > 0 && c.value < 2) give((1 - c.value) * 100);
    if (inClaimUnit(c) && (c.per === undefined ? /quarterly|monthly|每季|每月/i.test(ctxText) || /m\/s|米\/秒|\bper\b|每/.test(claimText + c.text) : RATE_AFTER.has(c.per) || /quarterly|每季/i.test(ctxText))) for (const f of FACTORS) give(size(c) * f);
  }
  const years = figures.filter(isYear);
  if (q.dimension === "month") for (const a of years) for (const b of years) if (a.value > b.value) give((a.value - b.value) * 12);
  for (let i = 0; i < amounts.length; i += 1) {
    for (let j = i + 1; j < amounts.length; j += 1) {
      const a = amounts[i]!;
      const b = amounts[j]!;
      if (sameUnit(a, b)) {
        // Two percentages differ by points, never by a percentage.
        if (inClaimUnit(a) && (q.kind !== "%" || q.points || SUM_RE.test(`${head} ${tail}`))) {
          give(size(a) + size(b));
          give(size(a) - size(b));
        }
        if (q.kind === "%" && !q.points && !a.points) {
          give((size(a) / size(b)) * 100);
          give((size(b) / size(a)) * 100);
          give((size(a) / size(b) - 1) * 100);
          give((size(b) / size(a) - 1) * 100);
        }
        if (q.kind === "" && q.dimension === null) {
          give(size(a) / size(b));
          give(size(b) / size(a));
        }
      }
      // A rate before a move in points: 5.00% after a rise of 25 bps was 4.75%.
      if (q.kind === "%" && !q.points && a.kind === "%" && b.kind === "%" && Boolean(a.points) !== Boolean(b.points)) {
        give(a.value + b.value);
        give(a.value - b.value);
      }
      if (q.kind !== "") continue;
      if (a.kind === "" && b.kind === "" && a.dimension !== b.dimension) {
        // So much for so many: a price each.
        if (fits(a.dimension, q.dimension) && (b.counted || b.dimension === null)) give(a.base / b.base);
        if (fits(b.dimension, q.dimension) && (a.counted || a.dimension === null)) give(b.base / a.base);
      }
      for (const [x, y] of [[a, b], [b, a]] as const) {
        if (y.kind !== "" || !fits(y.dimension, q.dimension)) continue;
        if (x.kind === "%") {
          give((x.value / 100) * y.base);
          // Back to the year before: 128.6亿元 after 14.3% growth was 112.5亿元.
          give(y.base / (x.value / 100));
          give(y.base / (1 + x.value / 100));
          give(y.base / (1 - x.value / 100));
          // Put up, tax added; taken off, or what is left after a share (59.0).
          give(y.base * (1 + x.value / 100));
          give(y.base * (1 - x.value / 100));
        }
        else if (x.dimension === null && y.dimension !== null) give(x.value * y.base);
        // So much a month, for so many months.
        else if (x.dimension === "month" && y.dimension !== "month" && y.dimension !== "time") {
          give(x.base * y.base);
          give(y.base / x.base);
        }
      }
    }
  }
  // Days as months, thirty to one.
  if (q.dimension === "month") for (const c of amounts) if (c.dimension === "time" && c.base % (30 * 86_400) === 0) give(c.base / (30 * 86_400));
  if (SUM_RE.test(claimText) && amounts.filter(inClaimUnit).length <= 16) {
    const parts = amounts.filter(inClaimUnit);
    parts.forEach((a, i) => parts.slice(i + 1).forEach((b, k) => parts.slice(i + k + 2).forEach((c) => sameUnit(a, b) && sameUnit(b, c) && give(size(a) + size(b) + size(c)))));
  }
  // What there was at the start: what there is, less what came, and what went added back.
  if (/[年期月]初|\b(?:opening|(?:start|beginning)\s+of)\b/i.test(claimText)) {
    const parts = amounts.filter((c) => inClaimUnit(c) && c.per === undefined);
    if (parts.length <= 6) for (const a of parts) for (const b of parts) for (const c of parts) if (a !== b && b !== c && a !== c && a.base > b.base + c.base) give(size(a) - size(b) + size(c));
  }
  const tolerance = decimals > 0 || q.kind === "%" || /约|about|approximately|nearly|roughly|around/i.test(head.slice(-24)) || step / target <= 0.02 ? step / 2 : 1e-9 * target;
  const reached = (within: number, spread: number) => {
    let hit = false;
    let chance = 0;
    for (const x of results) {
      if (Math.abs(x - target) <= within * 1.000001) hit = true;
      if (x >= target / 2 && x <= target * 2) chance += Math.min(1, (spread * 2) / (1.5 * target));
    }
    return hit && chance <= (says ? 0.5 : 0.2);
  };
  // Never further off than a tenth: 15,600 is not "about 20,000".
  if (reached(Math.min(tolerance, 0.1 * target), Math.max(tolerance, Math.min(step / 2, 0.025 * target)))) return true;
  // "About 10,000" of 80% of 12,480 (57.0): a round figure is good to half its first digit, and that wide anything is a
  // hit. Said to be rounded and within a hundredth, it is one.
  const hedged = HEDGE_RE.test(head.slice(-24)) || HEDGE_RE.test(tail.slice(0, 16));
  return hedged && reached(0.01 * target, 0.01 * target);
}
