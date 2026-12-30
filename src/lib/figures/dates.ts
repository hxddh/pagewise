/**
 * A date worked out from a date (58.0): "within forty-five days of 17 April" is by 1 June, and a contract of three
 * years from 1 January 2024 ends on 31 December 2026. Every such date was marked as not in the passage. The start and
 * the length have to belong together: the same sentence, or the passage's only date for a length that has none of its own.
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
/** Working days are not counted here: which days those are, the document does not say. */
const WORKING_RE = /^\s*(?:\(\d+\)\s*)?(?:(?:business|working|trading)\s+days?|个?(?:工作|交易)日)/i;
const BEFORE_RE = /^[^,;，；。]{0,20}\b(?:before|prior\s+to|ahead\s+of|in\s+advance|beforehand|(?<!is\s|if\s)earlier|prior(?=\s*(?:[,.;]|$)))|^\s*(?:个?(?:日|天|周|星期|月|年))?\s*(?:之|以)?前/i;
/** "1 June 前三十日", "提前三十日", "1 June minus 30 days"; the "前三十日" after "生效后" or "的" is the first thirty. */
const LEADS_BACK_RE = /(?:提前|减去?|\b(?:minus|less)|[^目当先后起内的，。、；：\s]\s*前)\s*(?:的|至少|最少|不少于|不迟于|约)*\s*$/i;

/** Whether a length is counted back from its date: Chinese says so before the length or after it (58.0). */
const countsBack = (length: Quantity, text: string) =>
  BEFORE_RE.test(text.slice(length.end)) || LEADS_BACK_RE.test(text.slice(Math.max(0, length.start! - 24), length.start));

/** Words that make two dates the ends of one stretch. */
const SPAN_RE = /\b(?:to|until|till|through|ends?|ended|ending|expir\w*|finish\w*|clos\w*|complet\w*|conclud\w*|terminat\w*)\b|[至到止—–~-]|届满|期满|结束|完成|终/i;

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

const sentenceOf = (text: string, at: number) => (text.slice(0, at).match(/[。！？!?\n]|\.(?=\s)/g) ?? []).length;

/** The sentence a figure stands in and the ones beside it, whatever lines they are broken into. */
function around(text: string, q: Quantity): string {
  const ends = [...text.matchAll(/[。！？!?]|\.(?=\s)/g)].map((m) => m.index + 1);
  const before = ends.filter((at) => at <= q.start!);
  const after = ends.filter((at) => at >= q.end!);
  return text.slice(before.at(-2) ?? 0, after[1] ?? text.length);
}

/** Of two dates, the one that comes first or last: which that is, a sum does not tell. */
const WHICHEVER_RE = /\bwhichever\b|\b(?:earlier|later|earliest|latest|sooner)\s+of\b|孰[早晚先后]|[较最][早晚先后]者|两者中/i;

const isLength = (q: Quantity) =>
  q.start !== undefined && q.per === undefined && q.value > 0 && ((q.dimension === "month" && Number.isInteger(q.base) && q.base < 1200) || (q.dimension === "time" && q.base % 86_400 === 0));

const CLAUSE_END_RE = /[，,；;。！？!?\n]|\.(?=\s|$)|\b(?:and|but|while)\b|而且|并且/i;
/** The words of the clause around a date. */
const clauseOf = (text: string, day: Day) =>
  text.slice(0, day.start).split(new RegExp(CLAUSE_END_RE, "gi")).at(-1)! + " " + text.slice(day.end).split(CLAUSE_END_RE)[0]!;

/** What a length runs from when that is an event, not a date: "of delivery", "验收合格后"; null where none is named. */
function eventOf(text: string, length: Quantity): string[] | null {
  const english = /^[^,;.]{0,24}?\b(?:of|from|after|following|before|prior\s+to)\s+(?:(?:the|its|their|this|such|an?|date|day|of|effective)\s+)*([a-z]{4,})/i.exec(text.slice(length.end));
  if (english) return [english[1]!.slice(0, 4).toLowerCase()];
  const before = text.slice(0, length.start!).split(CLAUSE_END_RE).at(-1)!;
  const chinese = /([一-鿿]{2,12}?)(?:之?日)?(?:起|后|前)(?:算|计算?|的|至少|最少|不少于)*\s*$/.exec(before)?.[1] ?? /^\s*(?:日|天|周|个?月|年)?(?:内|之内)?\s*(?:自|从)([一-鿿]{2,12}?)(?:之?日)?起/.exec(text.slice(length.end))?.[1];
  if (!chinese) return null;
  return Array.from({ length: chinese.length - 1 }, (_, i) => chinese.slice(i, i + 2)).filter((two) => !/[甲乙丙双]方|本合|合同|协议|应[于在自]|之日/.test(two));
}

/**
 * The dates a length can run from, and whether the passage says so: a date written with the length, or the date of the
 * event it runs from. Two dates in a sentence, or "within 30 days of delivery" beside the date of signing, leave it open.
 */
function startsFor(text: string, days: readonly Day[], length: Quantity): { from: Day; sure: boolean }[] {
  const at = length.start!;
  const one = (list: readonly Day[]) => new Set(list.map((d) => `${d.y}-${d.m}-${d.d}`)).size === 1;
  const near = days.filter((d) => sentenceOf(text, d.start) === sentenceOf(text, at));
  const after = near.filter((d) => d.start >= length.end! && /\b(?:of|from|after|following|before|prior\s+to|on)\b|[自从于在前后]/i.test(text.slice(length.end, d.start)) && !CLAUSE_END_RE.test(text.slice(length.end, d.start)));
  if (after.length > 0) return [{ from: after[0]!, sure: true }];
  const event = eventOf(text, length);
  const before = near.filter((d) => d.end <= at && !CLAUSE_END_RE.test(text.slice(d.end, at))).at(-1);
  // "1 June 前三十日": nothing but the words of counting stands between.
  if (before && (!event || text.slice(before.end, at).trim().length <= 8)) return [{ from: before, sure: true }];
  const reach = near.length > 0 ? near : one(days) ? days.slice(0, 1) : [];
  const named = event ? reach.filter((d) => event.some((word) => clauseOf(text, d).toLowerCase().includes(word))) : [];
  if (named.length > 0 && one(named)) return [{ from: named[0]!, sure: true }];
  return reach.map((from) => ({ from, sure: !event && near.length > 0 && one(near) }));
}

const wordsOf = (text: string) =>
  new Set([...(text.toLowerCase().match(/[a-z]{4,}/g) ?? []).map((w) => w.slice(0, 5)), ...(text.match(/[一-鿿]+/g) ?? []).flatMap((run) => Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)))]);

/**
 * Whether the claim speaks of `it` and of none of the passage's `others` (58.0): "payment within 30 days, delivery within
 * 45" makes two dates, and either was let through as the other. Told by the words around each that the other has not.
 */
function onlyOf(it: Quantity, others: readonly Quantity[], claimText: string, text: string): boolean {
  const said = wordsOf(claimText);
  const sentence = (q: Quantity) => text.split(/[。！？!?\n]|\.(?=\s)/)[sentenceOf(text, q.start!)] ?? "";
  const clause = (q: Quantity) => clauseOf(text, { y: 0, m: 0, start: q.start!, end: q.end! });
  return others.every((other) => {
    const near = sentenceOf(text, it.start!) === sentenceOf(text, other.start!) ? clause : sentence;
    const [mine, theirs] = [wordsOf(near(it)), wordsOf(near(other))];
    const count = (a: Set<string>, b: Set<string>) => [...a].filter((w) => !b.has(w) && said.has(w)).length;
    return count(mine, theirs) > count(theirs, mine);
  });
}

/** Which side of a length or a date is meant: [1] no sooner, [2] no later, [3] thereabouts. */
const SIDE_RE =
  /(\b(?:(?:no|not)\s+(?:less|fewer|earlier|sooner)\s+than|not\s+(?:before|until)|at\s+(?:least|the\s+earliest)|(?:a\s+)?minimum|earliest|more\s+than|longer\s+than|or\s+(?:more|longer|later)|on\s+or\s+after|from|after|since|starting|onwards?)\b|至少|最少|最早|不(?:得|应|能|可)?(?:少于|低于|早于)|超过|以上|起|方可|才[能可]|[之以]?后)|(\b(?:(?:no|not)\s+(?:later|more|longer)\s+than|at\s+(?:most|the\s+latest)|(?:a\s+)?maximum|latest|up\s+to|within|or\s+(?:less|earlier|before)|by|before|until|till|to|due|ends?|expires?|deadline)\b|最[迟晚多]|至多|不(?:得|应|能|可)?(?:超过|多于|迟于|晚于)|[之以]?[内前]|截[止至]|到期|届满|[至到])|(\b(?:about|approximately|around|roughly)\b|约|左右)/gi;
type Side = "early" | "late" | "about" | null;
const sideIn = (m: RegExpMatchArray | undefined): Side => (!m ? null : m[1] ? "early" : m[2] ? "late" : "about");

/** Whether a length is the least, the most or about what is allowed. Of days counted back, the least is the latest date. */
function sideOfLength(length: Quantity, text: string): Side {
  const before = [...text.slice(0, length.start).split(CLAUSE_END_RE).at(-1)!.matchAll(SIDE_RE)].filter((m) => !/^(?:from|after|since|starting|by|before|until|till|to|due|ends?|expires?|[之以]?[后前]|起|[至到]|到期|届满|deadline)$/i.test(m[0]));
  const after = /^\s*(?:个?(?:日|天|周|月|年))?\s*(?:以上|(?:之?后)?(?:方可|才[能可])|以内|之内|内|左右|or\s+(?:more|longer|less)\b|at\s+the\s+(?:earliest|latest)\b)/i.exec(text.slice(length.end))?.[0];
  const side = sideIn(before.at(-1)) ?? sideIn(after ? [...after.matchAll(SIDE_RE)].at(-1) : undefined);
  return !countsBack(length, text) || side === "about" ? side : side === "early" ? "late" : side === "late" ? "early" : null;
}

/** Whether the claim puts its date on the side the passage does: "by 31 January" is not "no earlier than". */
function sameSide(length: Quantity, ctxText: string, claimText: string, start: number, end: number): boolean {
  const passage = sideOfLength(length, ctxText);
  if (!passage) return true;
  const after = /^\s*(?:日|号)?\s*(?:或)?(?:[之以]?[前后内]|起|方可|才|左右|onwards?\b|or\s+(?:later|earlier|before)\b|at\s+the\s+(?:earliest|latest)\b)/i.exec(claimText.slice(end))?.[0];
  const claim = sideIn(after ? [...after.matchAll(SIDE_RE)].at(-1) : undefined) ?? sideIn([...claimText.slice(0, start).split(CLAUSE_END_RE).at(-1)!.matchAll(SIDE_RE)].at(-1));
  return passage === "late" ? claim !== "early" : claim === passage;
}

/**
 * Whether the date, year or length `q` of the claim is what the passage's own dates and lengths come to: "stated" from
 * the start the passage gives, "open" from one it does not say is the start.
 */
export function dateWorksOut(q: Quantity, claimText: string, claimQs: readonly Quantity[], ctx: readonly Quantity[], ctxText: string): "stated" | "open" | null {
  const days = daysIn(ctxText, ctx);
  if (days.length === 0 || q.start === undefined) return null;
  if (isLength(q)) {
    const spans = days.filter((a) =>
      days.some((b) => {
        if (utc(b) <= utc(a) || sentenceOf(ctxText, a.start) !== sentenceOf(ctxText, b.start)) return false;
        if (q.dimension === "month") return reached(a, q, false).some((d) => d.y === b.y && d.m === b.m && d.d === b.d);
        const between = (utc(b) - utc(a)) / 1000;
        return a.d !== undefined && b.d !== undefined && (between === q.base || between + 86_400 === q.base);
      }),
    );
    // From one date to the other; of three in a sentence, which two is not said.
    const joined = (a: Day) => days.some((b) => b.start > a.start && SPAN_RE.test(ctxText.slice(a.end, b.end + 12)));
    const dates = (a: Day) => new Set(days.filter((d) => sentenceOf(ctxText, d.start) === sentenceOf(ctxText, a.start)).map(utc)).size;
    return spans.length === 0 ? null : spans.some((a) => dates(a) === 2 && joined(a)) ? "stated" : "open";
  }
  const isYear = q.kind === "" && /^(?:19|20)\d{2}$/.test(q.text.trim());
  if (q.dimension !== "date" && !isYear) return null;
  // "July 2026": the year alone is what was not found, and the month has to be right with it.
  const said = daysIn(claimText, claimQs).find((d) => (q.dimension === "date" ? d.start === q.start : d.start <= q.start! && q.start! - d.start < 14));
  if (q.dimension === "date" && !said) return null;
  // "17 April plus forty-five days is 1 June": the claim sets out the sum itself, from the passage's date. Its length is held to the passage like any figure.
  const saidDays = daysIn(claimText, claimQs);
  const same = (a: Day, b: Day) => a.d !== undefined && a.y === b.y && a.m === b.m && a.d === b.d;
  const own = saidDays.filter((a) => a.start !== said?.start && days.some((b) => same(a, b)));
  const lengths = claimQs.filter(isLength);
  if (said && lengths.some((length) => !WORKING_RE.test(claimText.slice(length.start!)) && !WORKING_RE.test(claimText.slice(length.end)) && own.some((from) => reached(from, length, countsBack(length, claimText)).some((to) => same(to, said))))) return lengths.length === 1 && ctx.filter((c) => isLength(c) && c.dimension === lengths[0]!.dimension && c.base === lengths[0]!.base).every((c) => sameSide(c, ctxText, claimText, said.start, said.end)) && new Set(own.map(utc)).size === 1 ? "stated" : "open";
  const counted = ctx.filter(isLength).filter((length) => !WORKING_RE.test(ctxText.slice(length.start! + /^[\d.,\s]*/.exec(length.text)![0].length)) && !WORKING_RE.test(ctxText.slice(length.end)));
  const hits = (from: Day, length: Quantity) =>
    reached(from, length, countsBack(length, ctxText)).filter((to) => to.y === (said?.y ?? q.value) && (!said || (to.m === said.m && (said.d === undefined || to.d === undefined || to.d === said.d))));
  const reading = counted.map((length) => ({ length, starts: startsFor(ctxText, days, length).map((s) => ({ ...s, to: hits(s.from, length) })) }));
  // Every other term that comes to another date, one as long from another day among them.
  const others = reading.filter((r) => r.starts.every((s) => s.to.length === 0)).map((r) => r.length);
  const found = reading.flatMap(({ length, starts }) =>
    // From a month alone no day of a month follows.
    starts.filter((s) => s.to.length > 0).map((s) => s.sure && sameSide(length, ctxText, claimText, said?.start ?? q.start!, said?.end ?? q.end!) && !WHICHEVER_RE.test(around(ctxText, length)) && (said?.d === undefined || s.to.some((to) => to.d !== undefined)) && onlyOf(length, others, claimText, ctxText)),
  );
  return found.length === 0 ? null : found.some(Boolean) ? "stated" : "open";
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
/** The passage's only rate, the one the claim gives, or the one it speaks of. */
const rateMeant = (rate: Quantity, rates: readonly Quantity[], claimQs: readonly Quantity[], claimText: string, ctxText: string) => {
  const others = rates.filter((c) => c.value !== rate.value || periodOf(c, ctxText) !== periodOf(rate, ctxText));
  const given = (c: Quantity) => claimQs.some((n) => n.kind === "%" && n.value === c.value);
  return others.length === 0 || (given(rate) && !others.some(given)) || onlyOf(rate, others, claimText, ctxText);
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

const WORKING_DAYS_RE = /工作日|交易日|\b(?:business|working|trading)\s+days?\b/i;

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
  return found.length === 0 ? null : found.some((c) => plainRate(c, ctxText) && rateMeant(c, rates, claimQs, claimText, ctxText)) ? "stated" : "open";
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
        if (own.length > 3 || WORKING_DAYS_RE.test(claimText) || !plainRate(rate, ctxText) || !rateMeant(rate, rates, claimQs, claimText, ctxText)) return ((open = true), false);
        const free = !invented.some(others);
        // Another length in the passage ("due in 30 days") denies none; another principal does.
        open ||= invented.length > 0 && (told(base) || !others(base));
        return invented.length === 0 || (free && EXPLAINS_RE.test(claimText));
      }),
    );
  });
  return stated ? "stated" : open ? "open" : null;
}
