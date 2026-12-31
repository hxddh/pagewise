/**
 * A date worked out from a date (58.0, simpler in 59.0): any date the passage writes, and any length it or the claim
 * gives, counted the way the words count it. If one of them comes to the claim's date, that date stands. Which length
 * goes with which date is not judged: the rules that tried left right dates in doubt whenever another length was near,
 * and changed nothing the reader saw but a tooltip. What they caught alone was the sum of one term given for another.
 */
import type { Quantity } from "./read";

interface Day {
  y: number;
  m: number;
  /** Absent when only the month is written. */
  d?: number;
  start: number;
  end: number;
}

const DAY_MS = 86_400_000;
const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const MONTH_YEAR_RE = new RegExp(`\\b(${MONTHS})[a-z]*\\.?,?\\s+((?:19|20)\\d{2})\\b|((?:19|20)\\d{2})\\s*年\\s*(\\d{1,2})\\s*月(?!\\s*\\d)`, "gi");
const monthNumber = (name: string) => MONTHS.split("|").indexOf(name.slice(0, 3).toLowerCase()) + 1;
const WORKING_DAYS_RE = /工作日|交易日|\b(?:business|working|trading)\s+days?\b/i;
/** Words that count a length back from its date, after it and before it. */
const BEFORE_RE = /^[^,;,；。]{0,20}\b(?:before|prior\s+to|ahead\s+of|in\s+advance|beforehand|(?<!is\s|if\s)earlier|prior(?=\s*(?:[,.;]|$)))|^\s*(?:个?(?:日|天|周|星期|月|年))?\s*(?:之|以)?前/i;
const LEADS_BACK_RE = /(?:提前|减去?|\b(?:minus|less)|[^目当先后起内的，。、；：\s]\s*前)\s*(?:的|至少|最少|不少于|不迟于|约)*\s*$/i;
const countsBack = (length: Quantity, text: string) =>
  BEFORE_RE.test(text.slice(length.end)) || LEADS_BACK_RE.test(text.slice(Math.max(0, length.start! - 24), length.start));
/** The day a thing began is told, not worked out. */
const BEGAN_RE = /\b(?:signed|(?:took|takes)\s+effect|effective|beg[ai]ns?|start(?:s|ed)?|commence[sd]?)\s+(?:on|from|in)?\s*$/i;
const BEGAN_ZH_RE = /^\s*日?\s*(?:起)?(?:签[订署]|生效|开始|起租)/;

/** The dates written in `text`, a month and year alone among them. */
function daysIn(text: string, read: readonly Quantity[]): Day[] {
  const whole = read.flatMap((q) =>
    q.dimension === "date" && q.start !== undefined && q.alt === undefined
      ? [{ y: Math.floor(q.base / 10_000), m: Math.floor(q.base / 100) % 100, d: q.base % 100, start: q.start, end: q.end! }]
      : [],
  );
  const months = [...text.matchAll(MONTH_YEAR_RE)]
    .map((m) => ({ y: Number(m[2] ?? m[3]), m: m[1] ? monthNumber(m[1]) : Number(m[4]), start: m.index, end: m.index + m[0].length }))
    .filter((m) => m.m >= 1 && m.m <= 12 && !whole.some((w) => m.start < w.end && m.end > w.start));
  return [...whole, ...months];
}

const utc = (day: Day) => Date.UTC(day.y, day.m - 1, day.d ?? 1);
const dayOf = (ms: number): Day => {
  const at = new Date(ms);
  return { y: at.getUTCFullYear(), m: at.getUTCMonth() + 1, d: at.getUTCDate(), start: 0, end: 0 };
};

function plusMonths(from: Day, months: number): Day {
  const n = from.y * 12 + from.m - 1 + months;
  const [y, m] = [Math.floor(n / 12), (n % 12) + 1];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { y, m, ...(from.d === undefined ? {} : { d: Math.min(from.d, last) }), start: 0, end: 0 };
}

/** The last day of a length that starts on `from`, counted from the day itself or from the day after it. */
function reached(from: Day, length: Quantity, back: boolean): Day[] {
  const sign = back ? -1 : 1;
  if (length.dimension === "month") {
    const to = plusMonths(from, sign * length.base);
    return from.d === undefined ? [to, plusMonths(to, -sign)] : [to, dayOf(utc(to) - sign * DAY_MS)];
  }
  if (from.d === undefined) return [];
  const to = utc(from) + sign * length.base * 1000;
  return [dayOf(to), dayOf(to - sign * DAY_MS)];
}

const isLength = (q: Quantity) =>
  q.start !== undefined && q.per === undefined && q.value > 0 && ((q.dimension === "month" && Number.isInteger(q.base) && q.base < 1200) || (q.dimension === "time" && q.base % 86_400 === 0));

/** The lengths of `text` that can be counted: which days are working days, the document does not say. */
const lengthsIn = (text: string, read: readonly Quantity[]) =>
  read.filter((q) => isLength(q) && !WORKING_DAYS_RE.test(text.slice(q.start, q.end! + 16).split(/[，,；;。]/)[0]!)).map((q) => ({ q, back: countsBack(q, text) }));

/** Whether the date, year or length `q` of the claim is what a date and a length, or two dates, come to. */
export function dateWorksOut(q: Quantity, claimText: string, claimQs: readonly Quantity[], ctx: readonly Quantity[], ctxText: string): boolean {
  const days = daysIn(ctxText, ctx);
  if (days.length === 0 || q.start === undefined) return false;
  const same = (a: Day, b: Day) => a.y === b.y && a.m === b.m && (a.d === undefined || b.d === undefined || a.d === b.d);
  if (isLength(q)) return days.some((a) => days.some((b) => utc(b) > utc(a) && (a.d === undefined) === (b.d === undefined) && reached(a, q, false).some((to) => same(to, b))));
  const said = daysIn(claimText, claimQs).find((d) => q.start! >= d.start && q.start! < d.end);
  // "It ends in 2027": the year is all that is said.
  const year = !said && q.kind === "" && /^(?:19|20)\d{2}$/.test(q.text.trim());
  const [from, to] = said ? [said.start, said.end] : [q.start, q.end!];
  if ((!said && !year) || BEGAN_RE.test(claimText.slice(0, from)) || BEGAN_ZH_RE.test(claimText.slice(to))) return false;
  return [...lengthsIn(ctxText, ctx), ...lengthsIn(claimText, claimQs)].some(({ q: length, back }) => days.some((day) => reached(day, length, back).some((end) => (said ? same(end, said) : end.y === q.value))));
}

/** The sentence a figure stands in and the ones beside it, whatever lines they are broken into. */
function around(text: string, q: Quantity): string {
  const ends = [...text.matchAll(/[。！？!?]|\.(?=\s)/g)].map((m) => m.index + 1);
  const before = ends.filter((at) => at <= q.start!);
  const after = ends.filter((at) => at >= q.end!);
  return text.slice(before.at(-2) ?? 0, after[1] ?? text.length);
}

const YEARLY_RE = /年化|按年|每年|一年|年利率|全年|\b(?:a|per|each)\s+year\b|\b(?:annual(?:ly|i[sz]ed)?|yearly)\b/i;
/** How many of a rate's periods a year has, for each way of counting. */
const IN_A_YEAR: ReadonlyArray<readonly [string, RegExp, readonly number[]]> = [
  ["day", /每[^，,。；;]{0,4}?[日天]|按[日天]|\bper\s+day\b|\b(?:each|a)\s+day\b|\bdaily\b/i, [365, 360, 366]],
  ["week", /每周|\b(?:per|each|a)\s+week\b|\bweekly\b/i, [52]],
  ["month", /每个?月|按月|月利率|\b(?:per|each|a)\s+month\b|\bmonthly\b/i, [12]],
  ["quarter", /每季|\b(?:per|each|a)\s+quarter\b|\bquarterly\b/i, [4]],
];

/** Within the digits the claim writes it in. */
function rounds(value: number, q: Quantity): boolean {
  const digits = /\d[\d,]*(?:\.\d+)?/.exec(q.text)?.[0].replace(/,/g, "") ?? "";
  const step = 10 ** -(digits.split(".")[1]?.length ?? 0) * (q.kind === "%" ? 1 : Number(digits) > 0 ? Math.abs(q.base) / Number(digits) : 1);
  return Math.abs(value - (q.kind === "%" ? q.value : q.base)) <= (step / 2) * 1.000001;
}

const ratesIn = (ctx: readonly Quantity[]) => ctx.filter((c) => c.kind === "%" && !c.points && c.start !== undefined);
/** What a rate is counted by, written with it or beside it. */
const periodOf = (rate: Quantity, text: string) => rate.per ?? IN_A_YEAR.find(([, re]) => re.test(text.slice(Math.max(0, rate.start! - 24), rate.end! + 16)))?.[0];
/** The passage's only rate, or the one the claim gives. */
const rateMeant = (rate: Quantity, rates: readonly Quantity[], claimQs: readonly Quantity[], ctxText: string) => {
  const others = rates.filter((c) => c.value !== rate.value || periodOf(c, ctxText) !== periodOf(rate, ctxText));
  const given = (c: Quantity) => claimQs.some((n) => n.kind === "%" && n.value === c.value);
  return others.length === 0 || (given(rate) && !others.some(given));
};

/** A cap, a least charge, days free of it, steps: what is charged is then more or less than amount times rate times time. */
const QUALIFIED_RE = new RegExp(
  "复利|利滚利|计入本金|\\bcompound|超过|超出|[高低多少]于|为限|[上下]限|封顶|最[高低多少]|至[多少]|宽限|免[息收除]|减半|阶梯|分段|孰[高低]|较[高低]者|第\\s*[\\d一二三四五六七八九十]+\\s*个?[日天月]" +
    "|\\b(?:cap(?:s|ped)?|ceiling|floor|maximum|minimum|at\\s+(?:least|most)|up\\s+to|exceed\\w*|excess|(?:no|not)\\s+(?:more|less|greater|fewer)|limited\\s+to|limit|grace|waive[ds]?|interest[- ]free|free\\s+of|thereafter|tier\\w*|(?:greater|lesser|higher|lower)\\s+of|whichever|(?:after|for)\\s+the\\s+first|from\\s+the\\s+\\w+\\s+day)\\b",
  "i",
);

/** How many days a text says a year is counted as: "a 365-day year", "一年按360天计算", "Actual/360". */
const yearsDays = (text: string) =>
  [...text.matchAll(/(?:年|\byear\b)[^。.;；]{0,16}?(?:36[056]|252)|(?:36[056]|252)(?!\d)[^。.;；]{0,24}?(?:年|\byears?\b|\bbasis\b|基[数准])|(?:act(?:ual)?|\b30|实际[^\d/]{0,6})\s*\/\s*(?:36[056])/gi)].flatMap((m) => (m[0].match(/36[056]|252/g) ?? []).map(Number));

/** Whether the passage's rate is all there is to the charge, for every day alike: what every sum with it rests on. */
export const plainRate = (rate: Quantity, ctxText: string) => {
  const said = around(ctxText, rate);
  return !QUALIFIED_RE.test(said) && !WORKING_DAYS_RE.test(said);
};

/** A rate for a day or a month as what it is for a year, where the claim says that is what it gives (58.0). */
export function annualised(q: Quantity, claimQs: readonly Quantity[], claimText: string, ctx: readonly Quantity[], ctxText: string): "stated" | "open" | null {
  if (q.kind !== "%" || q.points || (q.per !== undefined && q.per !== "year") || !YEARLY_RE.test(claimText)) return null;
  const rates = ratesIn(ctx);
  const found = rates.filter((c) => {
    const beside = ctxText.slice(Math.max(0, c.start! - 24), c.end! + 16);
    const [, , times] = IN_A_YEAR.find(([per, re]) => (c.per ? c.per === per : re.test(beside))) ?? [];
    // The year the passage counts by, or failing that the claim, is the only one.
    const days = [ctxText, claimText].map(yearsDays).find((said) => said.length > 0);
    return (times && times.length > 1 && days ? days : times)?.some((n) => rounds(c.value * n, q)) ?? false;
  });
  return found.length === 0 ? null : found.some((c) => plainRate(c, ctxText) && rateMeant(c, rates, claimQs, ctxText)) ? "stated" : "open";
}

/** How long a rate's period is, in the seconds or the months a duration is counted in. */
const PERIOD: Partial<Record<NonNullable<Quantity["per"]>, readonly [Quantity["dimension"], number]>> = {
  second: ["time", 1], minute: ["time", 60], hour: ["time", 3600], day: ["time", 86_400], week: ["time", 604_800],
  month: ["month", 1], quarter: ["month", 3], year: ["month", 12],
};

const AMOUNT = (q: Quantity) => q.kind === "" && q.value > 0 && q.dimension !== "date" && q.dimension !== "clock" && q.dimension !== "quarter";

const CUE_RE = /(本金|基数|逾期|拖欠|欠付|欠款|借款|贷款|货款|金额|按|以|\b(?:principal|loan|debt|amount|balance|overdue|on)\b)|违约金|滞纳金|利息|罚息|罚金|罚款|赔偿|费用?|\b(?:interest|penalt(?:y|ies)|fees?|charges?|damages|cost)\b/gi;

/** What the claim calls an amount: the sum a rate is taken of, or what it comes to; null where it does not say. */
function roleOf(q: Quantity, text: string): "principal" | "charge" | null {
  if (/^\s*(?:的?(?:本金|欠款|借款|货款)|(?:的\s*)?(?:万分|千分|百分)之|的?\s*\d[\d.]*\s*%|[×*]|\b(?:principal|loan|debt)\b)/i.test(text.slice(q.end))) return "principal";
  // The nearest word before it, in its own clause and after any other figure.
  const before = /[^，,。；;：:\d]*$/.exec(text.slice(Math.max(0, q.start! - 40), q.start))![0];
  const cue = [...before.matchAll(CUE_RE)].at(-1);
  return cue ? (cue[1] ? "principal" : "charge") : null;
}

/** Words that make the figures after them a case supposed, not a fact told. */
const EXAMPLE_RE =
  /(?:例如|比如|譬如|举例|假设|假定|假如|如果|倘若|若|(?:^|[，,。；;：:（(\s])如(?![下上期实何数同])|\b(?:for\s+(?:example|instance)|e\.g|if|suppos(?:e|ing)|assum(?:e|ing)|say|imagine)\b)(?:(?!\.\s)[^。！？!?\n]|(?<=e\.g)\.)*$/i;
/** "On $10,000, that is $150 a month": the rate explained, where the passage has no such amount of its own. */
const EXPLAINS_RE = /\b(?:that(?:['’]s|\s+is)|which\s+is|would\s+be|works?\s+out|comes?\s+to|amounts?\s+to)\b|也就是|相当于|折合|意味着/i;
/** What a sum is said to be for each of: "$300 per day", "每天的利息是 300 元"; the rate's own "per day" beside it is not that. */
function eachOf(q: Quantity, claimQs: readonly Quantity[], text: string): string | undefined {
  if (q.per) return q.per;
  let plain = text;
  for (const c of claimQs) if (c.kind === "%" && c.start !== undefined) plain = plain.slice(0, Math.max(0, c.start - 16)) + " ".repeat(Math.min(16, c.start) + c.end! - c.start) + plain.slice(c.end);
  const clause = /[^，,；;。]*$/.exec(plain.slice(0, q.start))![0] + " " + plain.slice(q.end, q.end! + 12);
  return IN_A_YEAR.find(([, re]) => re.test(clause))?.[0] ?? (YEARLY_RE.test(clause) ? "year" : undefined);
}
const supposed = (q: Quantity, text: string) => EXAMPLE_RE.test(text.slice(0, q.start)) || /^[^。！？!?\n]*为例/.test(text.slice(q.end));

/**
 * An example the claim sets itself (58.0): "3,000 on a million for ten days" of a rate of 0.03% a day. The claim's own
 * amount, times the passage's rate, times the periods it names, has to be the claim's own result; then all three stand.
 * Which is which the claim says, or their order does: worked backwards, a penalty of two million on one looked right.
 * A sum told as a fact has to start from the passage's own figures; one that starts from figures the passage neither has
 * nor has others for is "open".
 * One example of one rate: with more of either, another's length or rate made a wrong sum right.
 * Ten weeks are seventy of a daily rate's periods. Ten months are no sure number of them, and settle nothing.
 */
export function ownExample(q: Quantity, claimQs: readonly Quantity[], claimText: string, ctx: readonly Quantity[], ctxText: string): "stated" | "open" | null {
  if (!AMOUNT(q)) return null;
  const rates = ratesIn(ctx);
  const own = claimQs.filter(AMOUNT);
  if (rates.length === 0 || own.length < 2 || own.length > 6) return null;
  const told = (input: Quantity) => ctx.some((c) => c.base === input.base && (c.dimension === input.dimension || c.dimension === null || input.dimension === null));
  const others = (input: Quantity) => ctx.some((c) => AMOUNT(c) && c.per === undefined && c.dimension === input.dimension);
  let open = false;
  const stated = rates.some((rate) => {
    const beside = ctxText.slice(Math.max(0, rate.start! - 24), rate.end! + 16);
    const per = rate.per ?? (IN_A_YEAR.find(([, re]) => re.test(beside))?.[0] as Quantity["per"]);
    const [dimension, length] = (per && PERIOD[per]) ?? [null, 1];
    return own.some((base) =>
      own.some((result) => {
        if (result === base || base.per || base.start === undefined || result.start === undefined) return false;
        const [from, to] = [roleOf(base, claimText), roleOf(result, claimText)];
        if (from === "charge" || to === "principal" || (!from && !to && base.start > result.start)) return false;
        // Dollars yield no yuan; an amount with no unit written may be in either.
        if (base.dimension !== null && result.dimension !== null && base.dimension !== result.dimension) return false;
        const counts = own.filter((n) => n !== base && n !== result && !n.per && dimension !== null && n.dimension === dimension);
        // What it is for each day is one day's, whatever the days are.
        const each = eachOf(result, claimQs, claimText);
        const once = rounds((base.base * rate.value) / 100, result);
        const whole = counts.find((n) => rounds((base.base * rate.value * (n.base / length)) / 100, result));
        const used = each === undefined ? whole : counts[0];
        // Said for another period, in words of the sentence and not with the sum.
        if (each !== undefined && each !== per && !result.per && (once || whole) && [base, result, whole].some((n) => n?.start === q.start)) return ((open = true), false);
        // One period, only where no other length is named.
        const unsaid = dimension === null || !own.some((n) => n !== base && n !== result && (n.dimension === "time" || n.dimension === "month"));
        const holds = each !== undefined ? each === per && once : used !== undefined || (unsaid && once);
        if (!holds || ![base, result, used].some((n) => n?.start === q.start)) return false;
        const invented = supposed(base, claimText) ? [] : [base, used].filter((input) => input !== undefined && !told(input)) as Quantity[];
        // Two examples in one claim: which length goes with which sum is not told here.
        if (own.length > 3 || WORKING_DAYS_RE.test(claimText) || !plainRate(rate, ctxText) || !rateMeant(rate, rates, claimQs, ctxText)) return ((open = true), false);
        const free = !invented.some(others);
        // Another length in the passage ("due in 30 days") denies none; another principal does.
        open ||= invented.length > 0 && (told(base) || !others(base));
        return invented.length === 0 || (free && EXPLAINS_RE.test(claimText));
      }),
    );
  });
  return stated ? "stated" : open ? "open" : null;
}
