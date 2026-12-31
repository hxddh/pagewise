/**
 * Reads the figures of a text: numbers in digits and in words, their scale,
 * unit, sign, period and currency, dates, times and quarters, in English and
 * Chinese. What a figure means beside another is `compare.ts`.
 */
import {
  BASIS_POINTS_AFTER_RE,
  CN_FOLLOW_RE,
  COUNT_NOUN_RE,
  CURRENCY_SIGN,
  CURRENCY_WORD_AFTER_RE,
  EN_FOLLOW_RE,
  EN_SCALE,
  FAHRENHEIT_AFTER_RE,
  PERCENT_POINTS_AFTER_RE,
  SHORT_SCALE,
  currencyOfSign,
  periodAround,
  unitAfter,
  type Dimension,
  type QuantityKind,
  type RatePeriod,
} from "./lexicon";
import { movementOf } from "./movement";

export interface Quantity {
  value: number;
  kind: QuantityKind;
  dimension: Dimension;
  /** The value in the dimension's base unit (a month, a second, a dollar, a gram, °C). */
  base: number;
  text: string;
  start?: number;
  end?: number;
  /**
   * The other reading of an ambiguous figure; either matches. `01/03/2025` is
   * 3 January in the US and 1 March elsewhere; the 450 of `$450-500 million`
   * is 450 million, or 450.
   */
  alt?: number;
  /** A bare figure that counts things (`5000 units`, `12人`): never an amount in a unit. */
  counted?: boolean;
  /** What it is the so-manieth of: 次 in 第二次验收, 人 in 第二人民医院. A place in an order or a name, and no amount (59.0). */
  nth?: string;
  /** Written in °F; `base` is in °C, as a reading or, when the words say so, as a change. */
  fahrenheit?: boolean;
  /** The period a rate or amount is per. Two different periods differ; none matches either. */
  per?: RatePeriod;
  /** A `%` figure written in points: percentage points, or basis points divided by 100. */
  points?: "pp" | "bp";
  /** The words beside it say it is an amount of change (read for points and °F only). */
  change?: boolean;
}

const DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4,
  五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9,
};
const SMALL: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const LARGE: Record<string, number> = { 万: 1e4, 亿: 1e8 };
const CN = "零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟";

const EN_ONES = " one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const EN_TENS = "  twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
/** A month by its first three letters. */
const monthOf = (name: string) => "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(name.slice(0, 3).toLowerCase()) / 3 + 1;

export function chineseNumeral(s: string): number | null {
  const chars = [...s];
  if (chars.length > 1 && chars.every((ch) => ch in DIGIT)) {
    return Number(chars.map((ch) => DIGIT[ch]).join(""));
  }
  let total = 0;
  let section = 0;
  let digit = 0;
  let any = false;
  for (const ch of s) {
    if (ch in DIGIT) {
      digit = DIGIT[ch]!;
      any = true;
    } else if (ch in SMALL) {
      section += (digit || 1) * SMALL[ch]!;
      digit = 0;
      any = true;
    } else if (ch in LARGE) {
      // 万亿 is one scale: what stands before 亿 is counted in it, the 万 too (56.0). A second 亿 is no number.
      const unit = LARGE[ch]!;
      if (unit === 1e8 && total >= unit) return null;
      total = unit === 1e8 ? (total + section + digit) * unit : total + (section + digit) * unit;
      section = 0;
      digit = 0;
      any = true;
    } else {
      return null;
    }
  }
  return any ? total + section + digit : null;
}

export function englishNumeral(raw: string): number | null {
  const [first = "", second, ...more] = raw.toLowerCase().trim().split(/[-\s]+/);
  if (!first || more.length > 0) return null;
  const tens = EN_TENS.indexOf(first) * 10;
  const ones = EN_ONES.indexOf(second ?? first);
  if (second === undefined) return tens > 0 ? tens : ones > 0 ? ones : null;
  return tens > 0 && ones > 0 && ones < 10 ? tens + ones : null;
}

function isRangeDashAfterNumber(text: string, signPos: number, signChar: string): boolean {
  if (signChar !== "-" && signChar !== "\u2013") return false;
  const before = text.slice(Math.max(0, signPos - 16), signPos);
  // `"10 –15%"` or `"10 -15%"` after a number (and not `"from -15%"`) is a range upper bound.
  return /\d\s*(?:%|‰|‱)?\s*$/.test(before);
}

function hasValidNegativeBoundary(text: string, signPos: number, signChar: string): boolean {
  if (isRangeDashAfterNumber(text, signPos, signChar)) return false;
  if (signPos <= 0) return true;
  const prev = text[signPos - 1]!;
  return /[\s(（[{<:;=,，；：±]/.test(prev);
}

function withoutReferences(text: string): string {
  const mask = (m: string) => " ".repeat(m.length);
  return text
    .replace(/第\s*[\d一二三四五六七八九十百]+\s*页/g, mask)
    .replace(/第\s*[\d零〇一二三四五六七八九十百.]+\s*(?:条款|条|款|项|章|节|部分)/g, mask)
    .replace(/(?:附件|附表|附图|表|图)\s*[\d一二三四五六七八九十]+(?:\.\d+)*/g, mask)
    .replace(
      /(?:\b(?:sections?|clauses?|articles?|sec\.|tables?|figures?|figs?\.|exhibits?|appendi(?:x|ces)|schedules?)|§)\s*\d+(?:\.\d+)*(?:\s*(?:,|and|or|to|through|[-–])\s*(?:and\s+)?\d+(?:\.\d+)*)*/gi,
      mask,
    )
    .replace(/\bpp?\.\s*\d+(?:\s*[-–]\s*\d+)?/gi, mask)
    .replace(/\bpages?\s+\d+(?:\s*(?:[-–]|and|to)\s*\d+)?/gi, mask);
}

const IMPLICIT: Array<[RegExp, number]> = [
  [/每个?季度|按季度?/g, 3],
  [/每个?月|按月/g, 1],
  [/每一?年|按年/g, 12],
];

const ISO_DATE_RE = /\b(19\d{2}|20\d{2}|2100)[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/g;
const US_SLASH_DATE_RE = /\b(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(19\d{2}|20\d{2}|2100)\b/g;
const ZH_DATE_RE =
  /((?:19|20)\d{2}|[零〇一二三四五六七八九]{4})\s*年\s*(1[0-2]|0?[1-9]|十[一二]?|[一二三四五六七八九])\s*月\s*(3[01]|[12]\d|0?[1-9]|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*[日号]/g;
const MONTH = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const EN_MDY_DATE_RE = new RegExp(`\\b(${MONTH})\\.?\\s+(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,\\s*(19\\d{2}|20\\d{2}|2100)\\b`, "gi");
const EN_DMY_DATE_RE = new RegExp(`\\b(0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\.?,?\\s+(19\\d{2}|20\\d{2}|2100)\\b`, "gi");

const EN_WORD_RE =
  /\b((?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[-\s]+(?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|one|two|three|four|five|six|seven|eight|nine)\b/gi;

/** `三千万` on its own is a figure. */
const CN_SCALED_RE = /^[一二两三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+(?:[百佰千仟万亿])+$/;
const CN_SCALE_OF: Record<string, number> = { 百: 100, 千: 1e3, 万: 1e4, 亿: 1e8, 兆: 1e12 };
const NUMBER_RE = new RegExp(
  String.raw`(?:([+\-\u2212\u2013])(?=\S))?(?:(${CURRENCY_SIGN})\s*)?(?:([+\-\u2212\u2013])(?=\d))?` +
    // Thousands, Indian lakhs (`50,00,000`), or plain digits; then a decimal part.
    String.raw`(\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)(\.\d+)?` +
    String.raw`(?:\s*((?:[百千](?=[万亿]))?(?:万亿|[万亿])(?!元)|[百千](?=[万亿]?(?:元|美元|欧元|英镑|港元|港币|日元))|[百千](?![万亿\d零〇一二两三四五六七八九十百千米克瓦赫兆分]))` +
    String.raw`|\s+(thousand|million|billion|trillion|crores?|lakhs?|lacs?)\b|(\s?(?:bn|mn|tn)|mm|MM|[kKmMbBtT])\b)?\s*(%|‰|‱|percent\b|per\s+cent\b)?`,
  "gi",
);
function parseIntOrCn(raw: string): number | null {
  return /^\d+$/.test(raw) ? Number(raw) : chineseNumeral(raw);
}

/**
 * v31 R-21: `10:00 a.m.` and `10 a.m.` are one time of day. Until v31 the
 * first read as the numbers 10 and 0, and the 0 was "not in the passage".
 */
const CLOCK_RE = /\b([01]?\d|2[0-3])(?::([0-5]\d))?\s*([ap])\.?\s?m\b\.?|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi;
/** v31 R-21: a quarter by its ordinal. "third quarter" is read only as evidence, never asked of a claim. */
const QUARTER_RE = /\bQ([1-4])\b|第\s*([一二三四1-4])\s*季度?|(?<![一-鿿\d]|\d\s)([一二三四])季度|(?<=[年度])([一二三四])季度/gi;
const QUARTER_WORD_RE = /\b(first|second|third|fourth)[\s-]+quarter\b/gi;
const QUARTER_ORDINAL: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4 };
/**
 * v31 R-21: a space as a thousands separator — `EUR 1 000`, `12 500 €`. Taken
 * for one where nothing else reads it as two numbers: a no-break or thin
 * space, or a plain space next to a currency. Replaced by a comma, which
 * keeps every offset where it was.
 */
const SPACE_GROUPED_RE = /(?<![\d.,])(\d{1,3})((?:[    ]\d{3})+)(?![\d]|[.,]\d)/g;
const CODES = "EUR|CHF|SEK|NOK|DKK|PLN";
/** Whether a currency stands right before or after the digits. */
const beside = (codes: string, before: string, after: string) => {
  const [lead, trail] = [new RegExp(`(?:${codes}|${before})\\s?$`, "i"), new RegExp(`^\\s?(?:${codes}|${after})`, "i")];
  return (all: string, at: number, len: number) => lead.test(all.slice(Math.max(0, at - 4), at)) || trail.test(all.slice(at + len, at + len + 8));
};
const pricedAt = beside(`${CODES}|USD|GBP|CAD|AUD|SGD|KRW|INR|HKD|JPY|RMB|CNY`, "[$€£¥￥₩₹]", "euros?|dollars?|pounds?|rupees?|[€£$₩₹]");
/** Money written with a dot for thousands. `$0.125` per share is a decimal, so only these make a lone `x.xxx` grouping (Codex on #226). */
const continentalPricedAt = beside(CODES, "€", "euros?|€");

/**
 * v43: continental grouping — `1.234,56 €`, `1 234,56 €`, `EUR 1.500`,
 * `1.234.567`. Rewritten to `1,234.56` / `1,500` / `1,234,567`, the same
 * length, so every offset stays where it was.
 *
 * Taken for grouping only where nothing else reads it: a decimal comma after
 * the groups, two or more dot groups, or a single dot group of three digits
 * on an amount in a currency written with dot grouping (EUR, CHF, ...), not
 * led by zero; `$0.125` stays an eighth of a dollar. A bare
 * `1.500` stays 1.5: an ambiguous figure is never read as the one a thousand
 * times larger, so `EUR 1.5` cannot be "verified" by `EUR 1.500`.
 */
const DOT_GROUPED_RE = /(?<![\d.,])(\d{1,3})((?:\.\d{3})+)(?:,(\d{1,2}))?(?![\d]|[.,]\d)/g;
const SPACE_COMMA_DECIMAL_RE = /(?<![\d.,])(\d{1,3})((?:[    ]\d{3})+),(\d{1,2})(?![\d]|[.,]\d)/g;
const COMMA_DECIMAL_RE = /(?<![\d.,])(\d{1,3}),(\d{2})(?![\d]|[.,]\d)/g;

function joinSpaceGroups(input: string): string {
  return input
    .replace(SPACE_COMMA_DECIMAL_RE, (whole, lead: string, groups: string, dec: string, at: number, all: string) => {
      const hard = /[   ]/.test(groups);
      return hard || pricedAt(all, at, whole.length) ? `${lead}${groups.replace(/[    ]/g, ",")}.${dec}` : whole;
    })
    .replace(DOT_GROUPED_RE, (whole, lead: string, groups: string, dec: string | undefined, at: number, all: string) => {
      const many = groups.length > 4;
      // A lone `x.xxx` is grouping only on a dot-grouping currency, and never
      // with a leading zero: `$0.125` and `€0.125` are fractions.
      if (!dec && !many && (lead === "0" || !continentalPricedAt(all, at, whole.length))) return whole;
      return `${lead}${groups.replace(/\./g, ",")}${dec ? `.${dec}` : ""}`;
    })
    // `12,50 €`: two digits after a comma on a currency amount are cents, not a group.
    .replace(COMMA_DECIMAL_RE, (whole, lead: string, dec: string, at: number, all: string) =>
      pricedAt(all, at, whole.length) ? `${lead}.${dec}` : whole,
    )
    .replace(SPACE_GROUPED_RE, (whole, lead: string, groups: string, at: number, all: string) => {
      const hard = /[   ]/.test(groups);
      return hard || pricedAt(all, at, whole.length) ? `${lead}${groups.replace(/[    ]/g, ",")}` : whole;
    });
}

/** The text `quantities` reads figures from; every `start` / `end` is an offset into it. */
export function prepareText(input: string): string {
  // `194-million-parameter`, `30-day`: the hyphen joins a figure to its unit. One character for one, so offsets hold.
  const text = joinSpaceGroups(input).normalize("NFKC");
  return withoutReferences(text.replace(/(?<=\d)-(?=(?:thousand|million|billion|trillion|day|week|month|year|hour|minute|percent|basis)\b)/gi, " "));
}

export function quantities(input: string, options: { implicit?: boolean } = {}): Quantity[] {
  const text = prepareText(input);
  // A figure is shown as the passage spells it (`EUR 1 000`, not the joined
  // `EUR 1,000`) (Codex on #182). Joining keeps every offset, so the two line up.
  const source = withoutReferences(input.normalize("NFKC"));
  const shown = source.length === text.length ? source : text;
  const out: Quantity[] = [];
  // One flag per character taken by a figure already read (v43): a list of
  // spans searched on every push made a page of 25 000 figures quadratic.
  const takenAt = new Uint8Array(text.length + 1);
  const overlaps = (a: number, b: number) => {
    for (let i = Math.max(0, a); i < b && i < takenAt.length; i += 1) if (takenAt[i]) return true;
    return false;
  };
  const push = (
    start: number,
    end: number,
    value: number,
    kind: QuantityKind,
    rest: string,
    forcedDim: Dimension = null,
  ) => {
    if (!Number.isFinite(value) || overlaps(start, end)) return;
    // v44: the period the figure is per; a period written after it is shown with it.
    const period =
      forcedDim === "date" || forcedDim === "clock" || forcedDim === "quarter"
        ? { len: 0 }
        : periodAround(text.slice(Math.max(0, start - 32), start), text.slice(end, end + 48));
    takenAt.fill(1, Math.max(0, start), Math.min(end + period.len, takenAt.length));
    // Points are a percentage; which of the two they were written in decides what they match.
    let points: Quantity["points"];
    if (!kind && BASIS_POINTS_AFTER_RE.test(rest)) [value, kind, points] = [value / 100, "%", "bp"];
    else if (!kind && !forcedDim && PERCENT_POINTS_AFTER_RE.test(rest)) [kind, points] = ["%", "pp"];
    else if (kind === "‰") [value, kind] = [value / 10, "%"];
    else if (kind === "‱") [value, kind] = [value / 100, "%"];
    let dimension: Dimension = null;
    let factor = 1;
    if (!kind) {
      if (forcedDim === "date") {
        dimension = "date";
      } else {
        // The figure in `thirty-six (36) months` has its unit after the bracket.
        const [postDim, postFactor] = unitAfter(text[start - 1] === "(" ? rest.replace(/^\s*\)/, "") : rest);
        if (forcedDim !== null) {
          dimension = forcedDim;
          factor = postDim === forcedDim ? postFactor : 1;
        } else {
          dimension = postDim;
          factor = postFactor;
        }
      }
    }
    const fahrenheit = !kind && dimension === null && forcedDim === null && FAHRENHEIT_AFTER_RE.test(rest);
    if (fahrenheit) dimension = "temp";
    const nth = kind === "" && dimension === null && forcedDim === null && /第\s*$/.test(text.slice(Math.max(0, start - 3), start)) ? /^\s*(\p{Script=Han})/u.exec(rest)?.[1] : undefined;
    const change = (fahrenheit || points !== undefined) && movementOf(text, { start, end }).role === "change";
    out.push({
      value,
      kind,
      dimension,
      // A change in °F is a change in size only (5/9 °C a degree); a reading is offset by 32.
      base: fahrenheit ? (change ? (value * 5) / 9 : ((value - 32) * 5) / 9) : value * factor,
      text: shown.slice(start, end + period.len).replace(/(?<=\p{Script=Han})\n(?=\p{Script=Han})/gu, "").trim(),
      start,
      end: end + period.len,
      ...(fahrenheit ? { fahrenheit: true } : {}),
      ...(points ? { points } : {}),
      ...(change ? { change: true } : {}),
      ...(nth ? { nth } : {}),
      ...(!kind && dimension === null && COUNT_NOUN_RE.test(rest) ? { counted: true } : {}),
      ...(period.per ? { per: period.per } : {}),
    });
  };

  const pushDate = (start: number, end: number, y: number, m: number, d: number, ambiguous = false) => {
    if (overlaps(start, end) || y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return;
    const encoded = y * 10_000 + m * 100 + d;
    const count = out.length;
    push(start, end, encoded, "", "", "date");
    // v43: `01/03/2025` read day-first as well, when both readings are dates.
    if (ambiguous && d <= 12 && d !== m && out.length > count) out[out.length - 1]!.alt = y * 10_000 + d * 100 + m;
    // In passage context (`implicit: true`), a full date also substantiates its
    // standalone calendar year (e.g. "协议于二〇二五年生效" against "2025年1月1日").
    if (options.implicit) {
      out.push({ value: y, kind: "", dimension: "month", base: y * 12, text: String(y) });
      out.push({ value: y, kind: "", dimension: null, base: y, text: String(y) });
    }
  };

  // Calendar dates first so `2025-04-17`, `2025.04.17`, `04/17/2025`, `2025年4月17日`,
  // and `April 17, 2025` compare as one canonical date instead of misparsing `2025年`.
  for (const m of text.matchAll(ISO_DATE_RE)) {
    pushDate(m.index!, m.index! + m[0].length, Number(m[1]), Number(m[2]), Number(m[3]));
  }
  for (const m of text.matchAll(US_SLASH_DATE_RE)) {
    pushDate(m.index!, m.index! + m[0].length, Number(m[3]), Number(m[1]), Number(m[2]), true);
  }
  for (const m of text.matchAll(ZH_DATE_RE)) {
    const y = parseIntOrCn(m[1]!);
    const mo = parseIntOrCn(m[2]!);
    const d = parseIntOrCn(m[3]!);
    if (y !== null && mo !== null && d !== null) {
      pushDate(m.index!, m.index! + m[0].length, y, mo, d);
    }
  }
  for (const m of text.matchAll(EN_MDY_DATE_RE)) {
    pushDate(m.index!, m.index! + m[0].length, Number(m[3]), monthOf(m[1]!), Number(m[2]));
  }
  for (const m of text.matchAll(EN_DMY_DATE_RE)) {
    pushDate(m.index!, m.index! + m[0].length, Number(m[3]), monthOf(m[2]!), Number(m[1]));
  }
  for (const m of text.matchAll(CLOCK_RE)) {
    const hour = Number(m[1] ?? m[4]);
    const minute = Number(m[2] ?? m[5] ?? 0);
    const meridiem = m[3]?.toLowerCase();
    if (meridiem && (hour < 1 || hour > 12)) continue;
    const h24 = meridiem === "p" ? (hour % 12) + 12 : meridiem === "a" ? hour % 12 : hour;
    // A signed one is a UTC offset (`UTC -05:00`), and its sign is half of it (Codex on #182).
    // Not the dash of a range (`9:00-17:00`): the sign follows a space, a bracket or UTC/GMT.
    const signed = /(?:^|[\s(]|UTC|GMT)([+\-\u2212])\s?$/i.exec(text.slice(Math.max(0, m.index! - 5), m.index!));
    const start = signed ? m.index! - signed[0].length + signed[0].indexOf(signed[1]!) : m.index!;
    const sign = signed && signed[1] !== "+" ? -1 : 1;
    push(start, m.index! + m[0].length, sign * (h24 + minute / 60), "", "", "clock");
  }
  for (const m of text.matchAll(QUARTER_RE)) {
    const n = parseIntOrCn(m[1] ?? m[2] ?? m[3] ?? m[4]!);
    if (n !== null) push(m.index!, m.index! + m[0].length, n, "", "", "quarter");
  }
  if (options.implicit) {
    for (const m of text.matchAll(QUARTER_WORD_RE)) {
      push(m.index!, m.index! + m[0].length, QUARTER_ORDINAL[m[1]!.toLowerCase()]!, "", "", "quarter");
    }
  }

  if (options.implicit) {
    for (const [re, months] of IMPLICIT) {
      for (const m of text.matchAll(re)) {
        out.push({ value: months, kind: "", dimension: "month", base: months, text: m[0] });
      }
    }
  }
  for (const m of text.matchAll(new RegExp(`(百|千|万)\\n?分\\n?之\\s*([${CN}]+|\\d+(?:\\.\\d+)?)`, "g"))) {
    const v = /\d/.test(m[2]!) ? Number(m[2]) : chineseNumeral(m[2]!);
    const kind = ({ 百: "%", 千: "‰", 万: "‱" } as const)[m[1] as "百" | "千" | "万"];
    if (v !== null) push(m.index!, m.index! + m[0].length, v, kind, "");
  }
  // `三年半`, `18个月半`, `半年`. Anchored on the unit-and-半 itself and read
  // backwards for its number (v43): the old `(\d+|[一二…]+)?\s*(个月|年)半`
  // let every numeral of a long run start a match of its own, which took
  // seconds on a page of numerals.
  for (const m of text.matchAll(/(个月|年)半|(?<![上下])半\s*(个月|年)/g)) {
    let at = m.index!;
    let whole = 0;
    if (m[1]) {
      const before = new RegExp(`(\\d{1,6}|[${CN}]{1,12})\\s*$`).exec(text.slice(Math.max(0, at - 14), at));
      if (before) {
        const v = /\d/.test(before[1]!) ? Number(before[1]) : chineseNumeral(before[1]!);
        if (v === null) continue;
        whole = v;
        at -= before[0].length;
      }
    }
    const unit = m[1] ?? m[2]!;
    push(at, m.index! + m[0].length, whole + 0.5, "", unit);
  }
  for (const m of text.matchAll(NUMBER_RE)) {
    const matchStart = m.index!;
    const outerSign = m[1];
    const currRaw = m[2];
    const innerSign = m[3];
    const intPart = m[4]!;
    const decPart = m[5] ?? "";
    const cnScale = m[6];
    const enScale = m[7];
    const shortScale = m[8]?.trim();
    const pctRaw = m[9];

    const prefixDim =
      currRaw && (!/[A-Za-z]/.test(currRaw[0]!) || matchStart === 0 || !/[A-Za-z]/.test(text[matchStart - 1]!))
        ? currencyOfSign(currRaw)
        : null;

    let sign = 1;
    let effectiveStart = matchStart;
    if (innerSign) {
      if (innerSign !== "+") sign = -1;
    } else if (outerSign) {
      if (hasValidNegativeBoundary(text, matchStart, outerSign)) {
        if (outerSign !== "+") sign = -1;
      } else {
        effectiveStart = matchStart + outerSign.length;
      }
    }

    const rawEnd = matchStart + m[0].length;
    // Parenthesized accounting negatives: `(12.5%)`, `($1,200)`, `(1,284.50)` —
    // requires currency, rate (`%`/`‰`), decimal, or comma-grouped thousands inside
    // `(...)` so legal restatements like `thirty-six (36) months` or `(1)` list
    // markers are never misread as negative (30.0).
    const wrappedInAccountingParens =
      !outerSign &&
      !innerSign &&
      effectiveStart > 0 &&
      text[effectiveStart - 1] === "(" &&
      text[rawEnd] === ")" &&
      (prefixDim !== null || Boolean(pctRaw) || Boolean(decPart) || intPart.includes(","));
    if (wrappedInAccountingParens) {
      sign = -1;
      effectiveStart -= 1;
    }

    let scale = 1;
    let end = wrappedInAccountingParens ? rawEnd + 1 : rawEnd;
    let keepShortScale = false;
    // `3万`, `3千万`, `3千` (v43: a 千/百 after digits scales them, as it
    // does after Chinese numerals — `3千万元` was read as 3 and 千万).
    if (cnScale) scale = cnScale.replace("万亿", "兆").split("").reduce((acc, ch) => acc * (CN_SCALE_OF[ch] ?? 1), 1);
    else if (enScale) scale = EN_SCALE[enScale.toLowerCase()] ?? 1;
    else if (shortScale) {
      // Allow currency-qualified short scale (`$5m`, `5m USD`) as well as unambiguous
      // standalone scales (`100k`, `5M`, `2B`, `1T`) while leaving lowercase `5m` (meters/mins)
      // untouched when there is no currency context (41.0).
      const unambiguousStandalone =
        shortScale === "k" || shortScale === "K" || shortScale === "M" || shortScale === "B" || shortScale === "T" ||
        /^(?:bn|mn|tn|BN|MN|TN|Bn|Mn|Tn)$/.test(shortScale);
      if (unambiguousStandalone || (shortScale !== "mN" && (prefixDim !== null || CURRENCY_WORD_AFTER_RE.test(text.slice(end, end + 24))))) {
        scale = SHORT_SCALE[shortScale.toLowerCase()] ?? 1;
        keepShortScale = true;
      } else {
        // Back to where the letters start (v44): the match also took the space
        // after them, so `5mm thick` was cut to `5m` and lost its unit.
        end = matchStart + m[0].lastIndexOf(shortScale);
      }
    }

    const value = sign * Number(intPart.replace(/,/g, "") + decPart) * scale;
    const kind = (shortScale && !keepShortScale
      ? ""
      : pctRaw
        ? /^p/i.test(pctRaw)
          ? "%"
          : pctRaw
        : "") as QuantityKind;
    push(effectiveStart, end, value, kind, text.slice(end, end + 24), prefixDim);
  }
  // A page breaks its lines inside a number and before its unit too (59.0): 第二↵次, 二↵十日. Single digits under one another are a column.
  for (const m of text.matchAll(new RegExp(`(?:[${CN}]*[十百千拾佰仟]\\n(?=[${CN}])|[${CN}]+\\n(?=[十百千万亿拾佰仟]))?[${CN}]+`, "g"))) {
    const start = m.index!;
    const end = start + m[0].length;
    const rest = text.slice(end, end + 10).replace(/^\n/, "");
    const written = m[0].replace("\n", "");
    if (/分\n?之\n?$/.test(text.slice(Math.max(0, start - 4), start)) || /^分\n?之/.test(rest)) continue;
    // `35千克`: the 千 is the unit's, not a numeral.
    if (/^[百千]$/.test(m[0]) && /\d\s*$/.test(text.slice(Math.max(0, start - 3), start))) continue;
    if (!CN_FOLLOW_RE.test(rest) && !CN_SCALED_RE.test(written)) continue;
    const value = chineseNumeral(written);
    if (value !== null && value > 0) push(start, end, value, "", rest);
  }
  // English number words when followed by an explicit quantity unit ("fifteen business days", "thirty percent").
  for (const m of text.matchAll(EN_WORD_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    let afterRaw = text.slice(end, end + 32);
    // "eight GPUs": evidence for an 8, never asked of a claim.
    if (options.implicit && !EN_FOLLOW_RE.test(afterRaw) && !/^one$/i.test(m[0])) {
      const n = englishNumeral(m[0]);
      if (n !== null) out.push({ value: n, kind: "", dimension: null, base: n, text: m[0], counted: true });
    }
    if (!EN_FOLLOW_RE.test(afterRaw)) {
      // v43: the low end of a worded range takes the unit of its high end —
      // "five to ten years" is 5–10 years, as `5-10 years` is.
      const range = new RegExp(`^\\s*(?:to|or|through|-|–)\\s*${EN_WORD_RE.source}`, "i").exec(afterRaw);
      const tail = range ? text.slice(end + range[0].length, end + range[0].length + 32) : "";
      if (!range || !EN_FOLLOW_RE.test(tail)) continue;
      afterRaw = tail;
    }
    const val = englishNumeral(m[0]);
    if (val === null) continue;
    const after = afterRaw.replace(/^\s*\(\s*\d+\s*\)\s*/, " ");
    const scale = /^\s*(million|billion|thousand)\b/i.exec(after);
    if (/^\s*(?:percent\b|per\s+cent\b)/i.test(after)) push(start, end, val, "%", "");
    else if (scale) push(start, end, val * EN_SCALE[scale[1]!.toLowerCase()]!, "", after.slice(scale[0].length));
    else push(start, end, val, "", after);
  }

  // What the two ends of a range share is written once: `10–15%`, `10 to 15 days`,
  // `10至15万元`, `$450-500 million`.
  for (let i = 0; i + 1 < out.length; i += 1) {
    const a = out[i]!;
    const b = out[i + 1]!;
    if (a.start === undefined || a.end === undefined || b.start === undefined || a.end > b.start) continue;
    if (!/^\s*(?:[-–—~]|至|到|\bto\b|\band\b)\s*$/i.test(text.slice(a.end, b.start)) || /^(?:19|20)\d{2}$/.test(a.text.trim())) continue;
    if (a.kind === "" && a.dimension === null && b.kind !== "") {
      const written = b.points === "bp" || b.text.includes("‱") ? 100 : b.text.includes("‰") ? 10 : 1;
      a.kind = b.kind;
      a.value /= written;
      a.base = a.value;
      if (b.points) a.points = b.points;
      if (b.change) a.change = true;
    } else if (a.kind === "" && a.dimension === null && b.dimension !== null && b.value !== 0 && /^\d/.test(b.text)) {
      // Only a unit written after the high end is shared: in "$8 million in 2023 and $10 million", `$` is the second figure's own.
      a.dimension = b.dimension;
      if (b.fahrenheit) {
        a.fahrenheit = true;
        a.base = ((a.value - (b.change ? 0 : 32)) * 5) / 9;
      } else a.base = a.value * (b.base / b.value);
    } else if (a.kind === "" && b.kind === "" && /^\D*\d[\d,.]*$/.test(a.text) && /(?:million|billion|trillion|thousand|bn|mn|[MBKk万亿])\s*$/i.test(b.text)) {
      // The scale too; `$` stands before the low end only.
      const digits = Number(/\d[\d,.]*/.exec(b.text)?.[0].replace(/,/g, ""));
      if (digits > 0) a.alt = a.base * (b.value / digits);
      if (b.dimension === null && a.dimension !== null) b.dimension = a.dimension;
    }
  }

  return out;
}
