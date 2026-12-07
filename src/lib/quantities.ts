/**
 * Deterministic quantity, unit, basis-point, number-word, and calendar-date
 * extraction and comparison for citation verification.
 */

export type QuantityKind = "" | "%" | "‰" | "‱";
export type Dimension =
  | "month"
  | "day"
  | "workday"
  | "hour"
  | "minute"
  | "time"
  | "date"
  | "yuan"
  | "usd"
  | "eur"
  | "gbp"
  | "hkd"
  | "jpy"
  | "chf"
  | "cad"
  | "aud"
  | "sgd"
  | "krw"
  | "inr"
  | "data"
  | "mass"
  | "length"
  | "volume"
  | "power"
  | "freq"
  | "area"
  | "temp"
  /** A time of day, valued in hours (`10:30 a.m.` → 10.5) (v31 R-21). */
  | "clock"
  /** A calendar quarter by its ordinal (`Q3`, "third quarter", 第三季度) (v31 R-21). */
  | "quarter"
  | null;

export interface Quantity {
  value: number;
  kind: QuantityKind;
  dimension: Dimension;
  base: number;
  text: string;
  start?: number;
  end?: number;
}

const DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4,
  五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9,
};
const SMALL: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const LARGE: Record<string, number> = { 万: 1e4, 亿: 1e8 };
const CN = "零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟";

const EN_SCALE: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
};

const SHORT_SCALE: Record<string, number> = {
  k: 1e3,
  m: 1e6,
  b: 1e9,
  t: 1e12,
};

const EN_ONES: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const EN_TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const EN_MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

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
      total += (section + digit) * LARGE[ch]!;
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
  const clean = raw.toLowerCase().trim().replace(/-/g, " ").replace(/\s+/g, " ");
  if (clean in EN_ONES) return EN_ONES[clean]!;
  if (clean in EN_TENS) return EN_TENS[clean]!;
  const parts = clean.split(" ");
  if (parts.length === 2 && parts[0]! in EN_TENS && parts[1]! in EN_ONES && EN_ONES[parts[1]!]! < 10) {
    return EN_TENS[parts[0]!]! + EN_ONES[parts[1]!]!;
  }
  return null;
}

// Sub-month fixed durations normalize to seconds under `"time"`, so
// `3 days === 72 hours`, `2 hours === 120 minutes`, and `1.8 ms !== 1.8 s`.
const UNITS: Array<[RegExp, Dimension, number]> = [
  [/^个?工作日/, "workday", 1],
  [/^(?:business|working)\s+days?\b/i, "workday", 1],
  [/^个月/, "month", 1],
  [/^(?:months?)\b/i, "month", 1],
  [/^年/, "month", 12],
  [/^(?:years?|yrs?)\b/i, "month", 12],
  [/^个?季度/, "month", 3],
  [/^quarters?\b/i, "month", 3],
  [/^(?:周|星期|weeks?\b)/i, "time", 7 * 86_400],
  [/^(?:自然日|日历日|日|天|calendar\s+days?\b|days?\b)/i, "time", 86_400],
  [/^(?:个?小时|hours?\b|hrs?\b)/i, "time", 3_600],
  [/^(?:分钟|minutes?\b|mins?\b)/i, "time", 60],
  [/^(?:毫秒|milliseconds?\b|ms\b)/i, "time", 0.001],
  [/^(?:秒钟?|seconds?\b|secs?\b|s\b(?![a-z]))/i, "time", 1],
  [/^万亿元/, "yuan", 1e12],
  [/^亿元/, "yuan", 1e8],
  [/^万元/, "yuan", 1e4],
  [/^(?:元|人民币|rmb\b|cny\b)/i, "yuan", 1],
  [/^亿美元/, "usd", 1e8],
  [/^万美元/, "usd", 1e4],
  [/^(?:美元|美金|dollars?|usd\b)/i, "usd", 1],
  [/^亿欧元/, "eur", 1e8],
  [/^万欧元/, "eur", 1e4],
  [/^(?:欧元|euros?|eur\b)/i, "eur", 1],
  [/^万英镑/, "gbp", 1e4],
  [/^(?:英镑|pounds?|gbp\b)/i, "gbp", 1],
  [/^(?:亿港元|亿港币)/, "hkd", 1e8],
  [/^(?:万港元|万港币)/, "hkd", 1e4],
  [/^(?:港元|港币|hkd\b|hk\$)/i, "hkd", 1],
  [/^(?:亿日元|亿日圆)/, "jpy", 1e8],
  [/^(?:万日元|万日圆)/, "jpy", 1e4],
  [/^(?:日元|日圆|jpy\b|yen\b)/i, "jpy", 1],
  [/^(?:瑞士法郎|chf\b)/i, "chf", 1],
  [/^(?:加元|加拿大元|cad\b|ca\$|c\$)/i, "cad", 1],
  [/^(?:澳元|澳大利亚元|aud\b|au\$|a\$)/i, "aud", 1],
  [/^(?:新元|新加坡元|sgd\b|s\$)/i, "sgd", 1],
  [/^(?:韩元|krw\b)/i, "krw", 1],
  [/^(?:卢比|inr\b|rupees?\b)/i, "inr", 1],
  // Tech / data storage (42.0)
  [/^(?:TiB\b)/i, "data", 1024 ** 4],
  [/^(?:GiB\b)/i, "data", 1024 ** 3],
  [/^(?:MiB\b)/i, "data", 1024 ** 2],
  [/^(?:KiB\b)/i, "data", 1024],
  [/^(?:PB\b|petabytes?\b)/i, "data", 1e15],
  [/^(?:TB\b|terabytes?\b)/i, "data", 1e12],
  [/^(?:GB\b|gigabytes?\b)/i, "data", 1e9],
  [/^(?:MB\b|megabytes?\b)/i, "data", 1e6],
  [/^(?:KB\b|kilobytes?\b)/i, "data", 1e3],
  [/^(?:bytes?\b|字节)/i, "data", 1],
  // Mass (normalized to grams)
  [/^(?:metric\s+tons?\b|tonnes?\b|吨)/i, "mass", 1e6],
  [/^(?:kilograms?\b|kg\b|公斤|千克)/i, "mass", 1e3],
  [/^(?:milligrams?\b|mg\b|毫克)/i, "mass", 1e-3],
  [/^(?:micrograms?\b|µg\b|ug\b|微克)/i, "mass", 1e-6],
  [/^(?:grams?\b|克)/i, "mass", 1],
  // Area (before length so `km²` / `m²` / `平方米` match area first)
  [/^(?:sq\.?\s*km\b|km²|km2\b|平方公里|平方千米)/i, "area", 1e6],
  [/^(?:hectares?\b|公顷)/i, "area", 1e4],
  [/^(?:sq\.?\s*m\b|m²|m2\b|平方米|平米)/i, "area", 1],
  [/^(?:sq\.?\s*ft\b|square\s+feet\b|平方英尺)/i, "area", 0.09290304],
  // Length (normalized to meters)
  [/^(?:kilomet(?:er|re)s?\b|km\b|公里|千米)/i, "length", 1e3],
  [/^(?:centimet(?:er|re)s?\b|cm\b|厘米)/i, "length", 0.01],
  [/^(?:millimet(?:er|re)s?\b|mm\b|毫米)/i, "length", 0.001],
  [/^(?:micromet(?:er|re)s?\b|µm\b|um\b|微米)/i, "length", 1e-6],
  [/^(?:nanomet(?:er|re)s?\b|nm\b|纳米)/i, "length", 1e-9],
  [/^(?:met(?:er|re)s?\b|米)/i, "length", 1],
  // Volume (normalized to milliliters)
  [/^(?:millilit(?:er|re)s?\b|ml\b|毫升)/i, "volume", 1],
  [/^(?:lit(?:er|re)s?\b|升)/i, "volume", 1e3],
  // Power (normalized to watts)
  [/^(?:gigawatts?\b|GW\b|吉瓦)/i, "power", 1e9],
  [/^(?:megawatts?\b|MW\b|兆瓦)/i, "power", 1e6],
  [/^(?:kilowatts?\b|kW\b|千瓦)/i, "power", 1e3],
  [/^(?:watts?\b|瓦特?)/i, "power", 1],
  // Frequency (normalized to Hz)
  [/^(?:gigahertz\b|GHz\b|千兆赫)/i, "freq", 1e9],
  [/^(?:megahertz\b|MHz\b|兆赫)/i, "freq", 1e6],
  [/^(?:kilohertz\b|kHz\b|千赫)/i, "freq", 1e3],
  [/^(?:hertz\b|Hz\b|赫兹)/i, "freq", 1],
  // Temperature (Celsius)
  [/^(?:°C|℃|摄氏度)/i, "temp", 1],
];

const CN_FOLLOW = /^(?:个?工作日|个月|个?季度|年|周|星期|日|天|个?小时|学时|分钟|秒钟?|毫秒|万亿元|亿元|万元|元|亿美元|万美元|美元|美金|亿欧元|万欧元|欧元|万英镑|英镑|亿港元|亿港币|万港元|万港币|港元|港币|亿日元|万日元|日元|日圆|瑞士法郎|加元|澳元|新元|韩元|卢比|字节|吨|公斤|千克|克|毫克|微克|平方公里|平方千米|公顷|平方米|平米|平方英尺|公里|千米|厘米|毫米|微米|纳米|米|毫升|升|吉瓦|兆瓦|千瓦|瓦特?|千兆赫|兆赫|千赫|赫兹|摄氏度|个?基点|份|次|期|倍|名|台|套|项|人|页|条|款|%)/;
const CN_STANDALONE_SCALE = /^[一二两三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+(?:[百佰千仟万亿])+$/;
const SUFFIX_CURRENCY_RE = /^\s*(?:usd|eur|gbp|rmb|cny|hkd|jpy|chf|cad|aud|sgd|krw|inr|dollars?|euros?|pounds?|yen|rupees?)\b/i;
const EN_WORD_UNIT_FOLLOW =
  /^\s*(?:\(\s*\d+\s*\)\s*)?(?:business\s+days?|calendar\s+days?|years?|months?|quarters?|weeks?|days?|hours?|minutes?|seconds?|percent\b|per\s+cent\b|basis\s+points?\b|bps\b|dollars?|usd\b|euros?|eur\b|pounds?|gbp\b|chf\b|cad\b|aud\b|sgd\b|million\b|billion\b|thousand\b)/i;

function unitAfter(rest: string): [Dimension, number] {
  const r = rest.replace(/^\s+/, "");
  for (const [re, dim, factor] of UNITS) if (re.test(r)) return [dim, factor];
  return [null, 1];
}

function isBasisPointsAfter(rest: string): boolean {
  return /^\s*(?:bps\b|basis\s+points?\b|个?基点)/i.test(rest);
}

function currencyFromPrefix(raw: string | undefined): Dimension {
  if (!raw) return null;
  const s = raw.trim().toUpperCase();
  if (s === "$" || s === "USD" || s === "US$") return "usd";
  if (s === "€" || s === "EUR") return "eur";
  if (s === "£" || s === "GBP") return "gbp";
  if (s === "HK$" || s === "HKD") return "hkd";
  if (s === "JPY") return "jpy";
  if (s === "CHF") return "chf";
  if (s === "CAD" || s === "CA$" || s === "C$") return "cad";
  if (s === "AUD" || s === "AU$" || s === "A$") return "aud";
  if (s === "SGD" || s === "S$") return "sgd";
  if (s === "KRW" || s === "₩") return "krw";
  if (s === "INR" || s === "₹") return "inr";
  if (s === "¥" || s === "￥" || s === "RMB" || s === "CNY" || s === "人民币") return "yuan";
  return null;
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
const EN_MDY_DATE_RE =
  /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?,\s*(19\d{2}|20\d{2}|2100)\b/gi;
const EN_DMY_DATE_RE =
  /\b(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\s+(?:of\s+)?(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?,?\s+(19\d{2}|20\d{2}|2100)\b/gi;

const EN_WORD_RE =
  /\b((?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[-\s]+(?:one|two|three|four|five|six|seven|eight|nine))?|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|one|two|three|four|five|six|seven|eight|nine)\b/gi;

const NUMBER_RE =
  /(?:([+\-\u2212\u2013])(?=\S))?(?:(USD|US\$|HK\$|HKD|JPY|EUR|GBP|CHF|CAD|CA\$|C\$|AUD|AU\$|A\$|SGD|S\$|KRW|INR|RMB|CNY|人民币|[$€£¥￥₩₹])\s*)?(?:([+\-\u2212\u2013])(?=\d))?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*(万亿|[万亿])(?!元)|\s+(thousand|million|billion|trillion)\b|([kKmMbBtT])\b)?\s*(%|‰|‱|percent\b|per\s+cent\b)?/gi;

function parseIntOrCn(raw: string): number | null {
  return /^\d+$/.test(raw) ? Number(raw) : chineseNumeral(raw);
}

/**
 * v31 R-21: `10:00 a.m.` and `10 a.m.` are one time of day. Until v31 the
 * first read as the numbers 10 and 0, and the 0 was "not in the passage".
 */
const CLOCK_RE = /\b([01]?\d|2[0-3])(?::([0-5]\d))?\s*([ap])\.?\s?m\b\.?|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi;
/** v31 R-21: a quarter by its ordinal. "third quarter" is read only as evidence, never asked of a claim. */
const QUARTER_RE = /\bQ([1-4])\b|第\s*([一二三四1-4])\s*季度?/gi;
const QUARTER_WORD_RE = /\b(first|second|third|fourth)[\s-]+quarter\b/gi;
const QUARTER_ORDINAL: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4 };
/**
 * v31 R-21: a space as a thousands separator — `EUR 1 000`, `12 500 €`. Taken
 * for one where nothing else reads it as two numbers: a no-break or thin
 * space, or a plain space next to a currency. Replaced by a comma, which
 * keeps every offset where it was.
 */
const SPACE_GROUPED_RE = /(?<![\d.,])(\d{1,3})((?:[    ]\d{3})+)(?![\d]|[.,]\d)/g;
const CURRENCY_BEFORE_RE = /(?:EUR|USD|GBP|CHF|CAD|AUD|SGD|KRW|INR|HKD|JPY|RMB|CNY|SEK|NOK|DKK|PLN|[$€£¥￥₩₹])\s?$/i;
const CURRENCY_AFTER_RE = /^\s?(?:EUR|USD|GBP|CHF|CAD|AUD|SGD|KRW|INR|HKD|JPY|RMB|CNY|SEK|NOK|DKK|PLN|euros?|dollars?|pounds?|rupees?|[€£$₩₹])/i;

function joinSpaceGroups(input: string): string {
  return input.replace(SPACE_GROUPED_RE, (whole, lead: string, groups: string, at: number, all: string) => {
    const hard = /[   ]/.test(groups);
    const priced =
      CURRENCY_BEFORE_RE.test(all.slice(Math.max(0, at - 4), at)) ||
      CURRENCY_AFTER_RE.test(all.slice(at + whole.length, at + whole.length + 8));
    return hard || priced ? `${lead}${groups.replace(/[    ]/g, ",")}` : whole;
  });
}

export function quantities(input: string, options: { implicit?: boolean } = {}): Quantity[] {
  const text = withoutReferences(joinSpaceGroups(input).normalize("NFKC"));
  // A figure is shown as the passage spells it (`EUR 1 000`, not the joined
  // `EUR 1,000`) (Codex on #182). Joining keeps every offset, so the two line up.
  const source = withoutReferences(input.normalize("NFKC"));
  const shown = source.length === text.length ? source : text;
  const out: Quantity[] = [];
  const taken: Array<[number, number]> = [];
  const overlaps = (a: number, b: number) => taken.some(([s, e]) => a < e && b > s);
  const push = (
    start: number,
    end: number,
    value: number,
    kind: QuantityKind,
    rest: string,
    forcedDim: Dimension = null,
  ) => {
    if (!Number.isFinite(value) || overlaps(start, end)) return;
    taken.push([start, end]);
    if (!kind && isBasisPointsAfter(rest)) {
      [value, kind] = [value / 100, "%"];
    } else if (kind === "‰") {
      [value, kind] = [value / 10, "%"];
    } else if (kind === "‱") {
      [value, kind] = [value / 100, "%"];
    }
    let dimension: Dimension = null;
    let factor = 1;
    if (!kind) {
      if (forcedDim === "date") {
        dimension = "date";
      } else {
        const [postDim, postFactor] = unitAfter(rest);
        if (forcedDim !== null) {
          dimension = forcedDim;
          factor = postDim === forcedDim ? postFactor : 1;
        } else {
          dimension = postDim;
          factor = postFactor;
        }
      }
    }
    out.push({
      value,
      kind,
      dimension,
      base: value * factor,
      text: shown.slice(start, end).trim(),
      start,
      end,
    });
  };

  const pushDate = (start: number, end: number, y: number, m: number, d: number) => {
    if (overlaps(start, end) || y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return;
    const encoded = y * 10_000 + m * 100 + d;
    push(start, end, encoded, "", "", "date");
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
    pushDate(m.index!, m.index! + m[0].length, Number(m[3]), Number(m[1]), Number(m[2]));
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
    const mo = EN_MONTHS[m[1]!.toLowerCase().replace(/\.$/, "")];
    if (mo) pushDate(m.index!, m.index! + m[0].length, Number(m[3]), mo, Number(m[2]));
  }
  for (const m of text.matchAll(EN_DMY_DATE_RE)) {
    const mo = EN_MONTHS[m[2]!.toLowerCase().replace(/\.$/, "")];
    if (mo) pushDate(m.index!, m.index! + m[0].length, Number(m[3]), mo, Number(m[1]));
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
    const n = parseIntOrCn(m[1] ?? m[2]!);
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
  for (const m of text.matchAll(new RegExp(`(百|千|万)分之\\s*([${CN}]+|\\d+(?:\\.\\d+)?)`, "g"))) {
    const v = /\d/.test(m[2]!) ? Number(m[2]) : chineseNumeral(m[2]!);
    const kind = ({ 百: "%", 千: "‰", 万: "‱" } as const)[m[1] as "百" | "千" | "万"];
    if (v !== null) push(m.index!, m.index! + m[0].length, v, kind, "");
  }
  for (const m of text.matchAll(new RegExp(`(\\d+|[${CN}]+)?\\s*(个月|年)半|半\\s*(个月|年)`, "g"))) {
    const whole = m[1] ? (/\d/.test(m[1]) ? Number(m[1]) : chineseNumeral(m[1])) : 0;
    if (whole === null) continue;
    const unit = m[2] ?? m[3]!;
    push(m.index!, m.index! + m[0].length, whole + 0.5, "", unit);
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
    const shortScale = m[8];
    const pctRaw = m[9];

    const prefixDim =
      currRaw && (!/[A-Za-z]/.test(currRaw[0]!) || matchStart === 0 || !/[A-Za-z]/.test(text[matchStart - 1]!))
        ? currencyFromPrefix(currRaw)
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
    if (cnScale === "万亿") scale = 1e12;
    else if (cnScale === "亿") scale = 1e8;
    else if (cnScale === "万") scale = 1e4;
    else if (enScale) scale = EN_SCALE[enScale.toLowerCase()] ?? 1;
    else if (shortScale) {
      // Allow currency-qualified short scale (`$5m`, `5m USD`) as well as unambiguous
      // standalone scales (`100k`, `5M`, `2B`, `1T`) while leaving lowercase `5m` (meters/mins)
      // untouched when there is no currency context (41.0).
      const unambiguousStandalone =
        shortScale === "k" || shortScale === "K" || shortScale === "M" || shortScale === "B" || shortScale === "T";
      if (prefixDim !== null || SUFFIX_CURRENCY_RE.test(text.slice(end, end + 16)) || unambiguousStandalone) {
        scale = SHORT_SCALE[shortScale.toLowerCase()] ?? 1;
        keepShortScale = true;
      } else {
        end -= shortScale.length + (pctRaw ? m[0].slice(m[0].lastIndexOf(shortScale) + shortScale.length).length : 0);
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
    push(effectiveStart, end, value, kind, text.slice(end, end + 20), prefixDim);
  }
  for (const m of text.matchAll(new RegExp(`[${CN}]+`, "g"))) {
    const start = m.index!;
    const end = start + m[0].length;
    const rest = text.slice(end, end + 10);
    if (/分之$/.test(text.slice(Math.max(0, start - 2), start)) || /^分之/.test(rest)) continue;
    if (!CN_FOLLOW.test(rest) && !CN_STANDALONE_SCALE.test(m[0])) continue;
    const value = chineseNumeral(m[0]);
    if (value !== null && value > 0) push(start, end, value, "", rest);
  }
  // English number words when followed by an explicit quantity unit ("fifteen business days", "thirty percent").
  for (const m of text.matchAll(EN_WORD_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    const afterRaw = text.slice(end, end + 32);
    if (!EN_WORD_UNIT_FOLLOW.test(afterRaw)) continue;
    const val = englishNumeral(m[0]);
    if (val === null) continue;
    const strippedAfter = afterRaw.replace(/^\s*\(\s*\d+\s*\)\s*/, " ");
    if (/^\s*(?:percent\b|per\s+cent\b)/i.test(strippedAfter)) {
      push(start, end, val, "%", "");
    } else if (/^\s*(?:million|billion|thousand)\b/i.test(strippedAfter)) {
      const scWord = /^\s*(million|billion|thousand)\b/i.exec(strippedAfter)![1]!.toLowerCase();
      const restAfterScale = strippedAfter.replace(/^\s*(?:million|billion|thousand)\b/i, "");
      push(start, end, val * (EN_SCALE[scWord] ?? 1), "", restAfterScale);
    } else {
      push(start, end, val, "", strippedAfter);
    }
  }

  // Propagate shared trailing `%` or unit across range pairs (`10–15%`, `10 to 15 days`, `10至15万元`).
  for (let i = 0; i + 1 < out.length; i += 1) {
    const a = out[i]!;
    const b = out[i + 1]!;
    if (a.kind !== "" || a.dimension !== null) continue;
    if (b.kind === "" && b.dimension === null) continue;
    const aAt = a.start ?? text.indexOf(a.text);
    const aEnd = a.end ?? (aAt >= 0 ? aAt + a.text.length : -1);
    const bAt = b.start ?? (aEnd >= 0 ? text.indexOf(b.text, aEnd) : -1);
    if (aAt < 0 || aEnd < 0 || bAt < 0) continue;
    const between = text.slice(aEnd, bAt);
    if (/^\s*(?:[-–—~]|至|到|\bto\b|\band\b)\s*$/i.test(between)) {
      if (b.kind !== "") {
        a.kind = b.kind;
        // Match b's scaling (e.g. `‰` already divided by 10, `bps` divided by 100)
        if (b.text.includes("‰")) a.value /= 10;
        else if (b.text.includes("‱")) a.value /= 100;
        else if (isBasisPointsAfter(text.slice(bAt + b.text.length, bAt + b.text.length + 18))) a.value /= 100;
        a.base = a.value;
      } else if (b.dimension !== null && b.value !== 0) {
        const factor = b.base / b.value;
        a.dimension = b.dimension;
        a.base = a.value * factor;
      }
    }
  }

  return out;
}

function same(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

export function statedIn(q: Quantity, context: readonly Quantity[]): boolean {
  return context.some((c) => {
    if (c.kind !== q.kind) return false;
    if (q.dimension === "date" || c.dimension === "date") {
      return q.dimension === "date" && c.dimension === "date" && same(c.base, q.base);
    }
    if (q.dimension !== null && c.dimension !== null) {
      return q.dimension === c.dimension && same(c.base, q.base);
    }
    if (same(c.value, q.value)) return true;
    const dim = q.dimension ?? c.dimension;
    if (dim !== "time" && dim !== "month") {
      return same(c.base, q.base);
    }
    return false;
  });
}

/**
 * A claim that says which way a figure went (v31 R-03). Statements write
 * a loss or a decline as an accounting negative — `($1,200,000)`, `(5.2%)`,
 * `−5.2%` — and an honest sentence writes the same figure as a positive
 * number with the direction in words: "Operating loss was $1.2 million".
 */
const LOSS_DIRECTION =
  /\b(?:loss(?:es)?|lost|declin(?:e|ed|es|ing)|decreas(?:e|ed|es|ing)|fell|fall(?:s|en|ing)?|dropp(?:ed|ing)|drops?|deficit|shortfall|negative|down|lower|reduc(?:ed|tion|ing)|shr[ai]nk|shrunk|contract(?:ed|ion)|slump(?:ed)?|plunged?|tumbled?)\b|亏损|亏|下降|减少|下滑|下跌|降低|回落|缩减|萎缩|负增长|跌/i;

/** The clause of `text` (between , ; : and sentence ends) that holds `figure`; the whole text when it is not found. */
function clauseOf(text: string, figure: string, startAt?: number, endAt?: number): string {
  const at = startAt !== undefined ? startAt : text.indexOf(figure.normalize("NFKC"));
  if (at < 0) return text;
  const BOUNDARY = /[,;:，；：。!?！？\n]/;
  const isSentenceDot = (idx: number) =>
    text[idx] === "." && (!/\d/.test(text[idx - 1] ?? "") || !/\d/.test(text[idx + 1] ?? ""));
  let start = at;
  while (start > 0 && !BOUNDARY.test(text[start - 1]!) && !isSentenceDot(start - 1)) start -= 1;
  let end = endAt !== undefined ? endAt : at + figure.length;
  while (end < text.length && !BOUNDARY.test(text[end]!) && !isSentenceDot(end)) end += 1;
  return text.slice(start, end);
}

/** "lower bound", "lower limit": the figure's role, not its sign (Codex on #182). */
const BOUND_ROLE = /\blower[\s-]+(?:bounds?|limits?|thresholds?|ends?|floors?|caps?|ranges?)\b|下限/gi;

/** "fell to 5%", "降至 5%": the level it reached, which keeps its own sign (Codex on #182). */
const DESTINATION_BEFORE =
  /\b(?:fell|fall(?:s|en|ing)?|declin\w*|decreas\w*|dropp?\w*|reduc\w*|lowered|shr[aiu]nk\w*|contract\w*|slump\w*|plunge\w*|tumble\w*)\s+to\s*$|(?:降|跌|减|下滑|回落|缩减)(?:至|到)\s*$/i;

/** Whether a figure carries an explicit plus, also after a currency (`USD +3.2`; Codex on #182). */
const signedPositive = (text: string) => /^[^\d]*\+/.test(text.normalize("NFKC"));

const TABLE_BANNER_EN_RE =
  /\b(?:in\s+(?:(?:\$|US\$|USD|€|EUR|£|GBP|¥|RMB|CNY)\s+)?(thousands|millions|billions)|(?:\$|US\$|USD|€|EUR|£|GBP|¥|RMB|CNY)\s+in\s+(thousands|millions|billions))\b/gi;
const TABLE_BANNER_ZH_RE = /单位\s*[：:]\s*(?:人民币\s*)?(千元|万元|亿元|元)/g;

function extractTableBannerScales(context: string): Array<{ scale: number; dimension: Dimension }> {
  const out: Array<{ scale: number; dimension: Dimension }> = [];
  for (const m of context.matchAll(TABLE_BANNER_EN_RE)) {
    const raw = m[0];
    const unit = (m[1] ?? m[2] ?? "").toLowerCase();
    const scale = unit === "billions" ? 1e9 : unit === "millions" ? 1e6 : 1e3;
    const dimension: Dimension =
      /\$|USD/i.test(raw) ? "usd"
      : /€|EUR/i.test(raw) ? "eur"
      : /£|GBP/i.test(raw) ? "gbp"
      : /¥|RMB|CNY/i.test(raw) ? "yuan"
      : null;
    out.push({ scale, dimension });
  }
  for (const m of context.matchAll(TABLE_BANNER_ZH_RE)) {
    const unit = m[1]!;
    const scale = unit === "亿元" ? 1e8 : unit === "万元" ? 1e4 : unit === "千元" ? 1e3 : 1;
    out.push({ scale, dimension: "yuan" });
  }
  return out;
}

const BANNER_EXCEPT_RE = /\bexcept\s+[^)\n;]*/gi;
const PER_SHARE_ROW_RE = /\b(?:per\s+share|eps|earnings\s+per\s+share|dividends?\s+per\s+share)\b|每股/i;

export function unstatedQuantities(claim: string, context: string): Quantity[] {
  const ctx = quantities(context, { implicit: true });
  // Financial tables often declare units once in a banner (`(in $ millions)`,
  // `单位：万元`) and print bare numbers in cells (`42.5`). Project bare non-year
  // cell numbers through any banner scale present in the passage, while honoring
  // per-share / EPS rows (`except per share amounts`) so they stay unscaled (41.0).
  const banners = extractTableBannerScales(context);
  if (banners.length > 0) {
    const rowContext = context.normalize("NFKC").replace(BANNER_EXCEPT_RE, (m) => " ".repeat(m.length));
    const baseLen = ctx.length;
    for (let i = 0; i < baseLen; i += 1) {
      const q = ctx[i]!;
      if (q.kind !== "" || q.dimension !== null) continue;
      const isYear =
        Number.isInteger(q.value) &&
        q.value >= 1900 &&
        q.value <= 2099 &&
        !q.text.includes(".") &&
        !q.text.includes(",");
      if (isYear) continue;
      const localClause = clauseOf(rowContext, q.text, q.start, q.end);
      if (PER_SHARE_ROW_RE.test(localClause)) continue;
      for (const b of banners) {
        const scaled = q.value * b.scale;
        ctx.push({
          value: scaled,
          kind: "",
          dimension: b.dimension,
          base: scaled,
          text: q.text,
        });
      }
    }
  }
  // v31 R-03: with a loss / decline word in the claim, a positive figure the
  // claim did not sign itself is matched by magnitude against a negative one.
  // `+3.2%` against `-3.2%` is still caught: the claim wrote the sign.
  // The direction word must be in the figure's own clause: "Despite a loss in
  // customers, net income was $3.2 million" says nothing about net income's
  // sign (Codex on #182).
  return quantities(claim).filter(
    (q) => !statedIn(q, ctx) && !statedAsLoss(q, claim, ctx) && !statedAsDerived(q, claim, ctx),
  );
}

/**
 * Explicit operation-specific arithmetic/derivation cues required in the claim
 * figure's own clause before `statedAsDerived` will verify a 1-step calculation
 * against passage operands (42.0). Each cue only enables its matching operation
 * so e.g. a claimed "total" cannot pass by matching a difference, and claimed
 * "growth" cannot pass by matching a raw ratio.
 */
const SUM_CUE_RE =
  /\b(?:total(?:ing|ling|ed|s)?|combined|sum(?:\s+of)?|altogether|in\s+total|aggregate)\b|合计|总计|共计|总共|相加|之和|总额/i;
const DIFF_CUE_RE =
  /\b(?:net\s+(?:change|increase|decrease|gain|loss|difference)|difference(?:\s+of)?|delta|spread|grew\s+by|rose\s+by|increased\s+by|up\s+by|fell\s+by|dropped\s+by|declined\s+by|decreased\s+by|down\s+by|increase\s+of|decrease\s+of|decline\s+of|more\s+than|less\s+than|higher\s+by|lower\s+by)\b|差额|相差|净增|净减|净额|增长(?:了)?|增加(?:了)?|上升(?:了)?|下降(?:了)?|减少(?:了)?|涨幅|跌幅|增幅|降幅/i;
const PCT_CHANGE_CUE_RE =
  /\b(?:grew(?:\s+by)?|growth(?:\s+(?:of|rate))?|rose(?:\s+by)?|increased?(?:\s+(?:by|of))?|up(?:\s+by)?|fell(?:\s+by)?|dropped?(?:\s+by)?|declined?(?:\s+(?:by|of))?|decreased?(?:\s+(?:by|of))?|down(?:\s+by)?|yoy|year[- ]over[- ]year|qoq|quarter[- ]over[- ]quarter|change|delta)\b|增长(?:了)?|增加(?:了)?|上升(?:了)?|下降(?:了)?|减少(?:了)?|同比|环比|涨幅|跌幅|增幅|降幅/i;
const PCT_PART_WHOLE_CUE_RE =
  /\b(?:margin|share(?:\s+of)?|proportion(?:\s+of)?|accounted\s+for)\b|占比|比重|毛利率|净利率|利润率/i;
const PCT_RATIO_CUE_RE =
  /\b(?:ratio|percentage\s+of|%\s+of|represent(?:ed|s|ing)?)\b|比率|比例/i;
const AVERAGE_CUE_RE = /\b(?:average|mean)\b|平均|均值/i;
const SCALE_CUE_RE =
  /\b(?:total(?:ing|ling|ed|s)?|combined|in\s+total|percent\s+of|%\s+of|times|multiple|fold)\b|合计|总计|共计|倍/i;
const QUOTIENT_CUE_RE = /\b(?:times|multiple|fold|ratio)\b|倍|比率/i;
const SKIP_DERIVED_DIM = new Set<Dimension>(["date", "clock", "quarter"]);

function dimsCompatible(a: Dimension, b: Dimension): boolean {
  return a === b || a === null || b === null;
}

function approxDerived(computed: number, target: number, isPercent: boolean): boolean {
  if (!Number.isFinite(computed)) return false;
  const tol = isPercent
    ? Math.max(0.015 * Math.abs(target), 0.06)
    : Math.max(0.005 * Math.abs(target), 1e-6);
  return Math.abs(computed - target) <= tol;
}

/**
 * Verify a 1-step derived figure (`a + b`, `a - b`, `a + b + c`, `(b - a) / a`,
 * `a / b`, `a × b`, or average) strictly for the arithmetic operation explicitly
 * announced by the figure's own clause (42.0).
 */
export function statedAsDerived(
  q: Quantity,
  claim: string,
  context: readonly Quantity[],
): boolean {
  if (SKIP_DERIVED_DIM.has(q.dimension)) return false;
  const text = claim.normalize("NFKC");
  const clause = clauseOf(text, q.text, q.start, q.end);
  const allowSum = SUM_CUE_RE.test(clause);
  const allowDiff = DIFF_CUE_RE.test(clause);
  const allowPctChange = PCT_CHANGE_CUE_RE.test(clause);
  const allowPctPartWhole = PCT_PART_WHOLE_CUE_RE.test(clause);
  const allowPctRatio = PCT_RATIO_CUE_RE.test(clause);
  const allowAvg = AVERAGE_CUE_RE.test(clause);
  const allowScale = SCALE_CUE_RE.test(clause);
  const allowQuotient = QUOTIENT_CUE_RE.test(clause);
  if (
    !allowSum &&
    !allowDiff &&
    !allowPctChange &&
    !allowPctPartWhole &&
    !allowPctRatio &&
    !allowAvg &&
    !allowScale &&
    !allowQuotient
  ) {
    return false;
  }

  // Collect calendar years in reading order to detect whether source periods
  // run ascending (e.g. 2024 → 2025) or descending (e.g. 2025 | 2024).
  const years: Quantity[] = [];
  const operands: Quantity[] = [];
  const seen = new Set<string>();
  for (const c of context) {
    if (SKIP_DERIVED_DIM.has(c.dimension)) continue;
    // Skip bare 4-digit calendar years as arithmetic operands even when
    // `quantities(..., { implicit: true })` inherited a nearby currency dimension.
    if (c.kind === "" && /^(?:19|20)\d{2}$/.test(c.text.trim())) {
      years.push(c);
      continue;
    }
    const k = `${c.kind}|${c.dimension ?? ""}|${c.base}`;
    if (seen.has(k)) continue;
    seen.add(k);
    operands.push(c);
    if (operands.length >= 24) break;
  }
  if (operands.length < 2) return false;

  // Detect whether the passage lists periods in reverse chronological order
  // (e.g. "2025: $120M; 2024: $100M" or a 10-K table "| 2025 | 2024 |").
  const distinctYears: number[] = [];
  for (const y of years) {
    if (!distinctYears.includes(y.value)) distinctYears.push(y.value);
  }
  const reverseChronological =
    distinctYears.length >= 2 && distinctYears[0]! > distinctYears[1]!;

  const isPct = q.kind === "%";
  const target = isPct ? q.value : q.base;
  const cleanClause = clause.replace(BOUND_ROLE, " ");
  const claimDecline = LOSS_DIRECTION.test(cleanClause);
  const claimGrow =
    /\b(?:grew|growth|rose|increased?|up|gain(?:ed)?|higher)\b|增长|增加|上升|涨幅|增幅/i.test(
      cleanClause,
    );
  const wantLossMag = q.value > 0 && !signedPositive(q.text) && claimDecline;
  const matchesTarget = (val: number) =>
    approxDerived(val, target, isPct) || (wantLossMag && approxDerived(val, -target, isPct));
  const matchesDirectionalDelta = (delta: number) => {
    if (claimGrow && !claimDecline) return delta > 0 && approxDerived(delta, target, isPct);
    if (claimDecline && !claimGrow) {
      return delta < 0 && (approxDerived(delta, target, isPct) || (wantLossMag && approxDerived(delta, -target, isPct)));
    }
    return matchesTarget(delta);
  };

  const allowPctPointDiff =
    /\b(?:percentage\s+points?|pp|pts|basis\s+points?|bps|difference|spread|gap)\b|百分点|基点|差额|相差/i.test(
      cleanClause,
    );

  // Pairwise 1-step arithmetic checks, strictly gated by the claimed operation
  // and bound to source period order for directional changes.
  for (let i = 0; i < operands.length; i += 1) {
    const a = operands[i]!;
    for (let j = i + 1; j < operands.length; j += 1) {
      const b = operands[j]!;
      // Chronological baseline → current pair based on source period order.
      const baseOp = reverseChronological ? b : a;
      const currOp = reverseChronological ? a : b;

      // 1. Addition, subtraction, or average of compatible quantities
      if (a.kind === q.kind && b.kind === q.kind && dimsCompatible(a.dimension, b.dimension) && dimsCompatible(q.dimension, a.dimension ?? b.dimension)) {
        const av = isPct ? a.value : a.base;
        const bv = isPct ? b.value : b.base;
        const baseV = isPct ? baseOp.value : baseOp.base;
        const currV = isPct ? currOp.value : currOp.base;
        if (allowSum && matchesTarget(av + bv)) {
          return true;
        }
        if (allowDiff && (!isPct || allowPctPointDiff)) {
          if (claimGrow !== claimDecline) {
            if (matchesDirectionalDelta(currV - baseV)) return true;
          } else if (matchesTarget(av - bv) || matchesTarget(bv - av)) {
            return true;
          }
        }
        if (isPct && allowPctChange && !allowPctPointDiff && baseV !== 0) {
          const pctDelta = ((currV - baseV) / Math.abs(baseV)) * 100;
          if (matchesDirectionalDelta(pctDelta)) return true;
        }
        if (allowAvg && matchesTarget((av + bv) / 2)) {
          return true;
        }
      }

      // 1b. Explicit percentage-point difference (`"rose by 20 percentage points"` on 10% → 30%)
      if (!isPct && q.dimension === null && allowPctPointDiff && a.kind === "%" && b.kind === "%") {
        if (claimGrow !== claimDecline) {
          if (matchesDirectionalDelta(currOp.value - baseOp.value)) return true;
        } else if (matchesTarget(a.value - b.value) || matchesTarget(b.value - a.value)) {
          return true;
        }
      }

      // 2. Percentage change `(curr - base) / |base| * 100`, part-of-whole margin/share
      //    (`part / whole * 100` where `|part| <= |whole|`), or ordered ratio `curr / base * 100`
      if (isPct && a.kind === "" && b.kind === "" && dimsCompatible(a.dimension, b.dimension)) {
        if (allowPctChange && baseOp.base !== 0) {
          const pctDelta = ((currOp.base - baseOp.base) / Math.abs(baseOp.base)) * 100;
          if (matchesDirectionalDelta(pctDelta)) return true;
        }
        if (allowPctPartWhole) {
          // Margin / share / proportion is part-over-whole (`|numerator| <= |denominator|`),
          // never the reciprocal `whole / part` (e.g. $100 / $25 = 400%).
          const [part, whole] = Math.abs(a.base) <= Math.abs(b.base) ? [a.base, b.base] : [b.base, a.base];
          if (whole !== 0 && matchesTarget((part / whole) * 100)) return true;
        }
        if (allowPctRatio && !allowPctPartWhole && baseOp.base !== 0) {
          if (matchesTarget((currOp.base / baseOp.base) * 100)) return true;
        }
      }

      // 3. Percentage of amount (`10% × $500k = $50k`) or dimensionless scaling / multiple
      if (!isPct) {
        if (allowScale && a.kind === "%" && b.kind === "" && dimsCompatible(q.dimension, b.dimension)) {
          if (matchesTarget((a.value / 100) * b.base)) return true;
        }
        if (allowScale && b.kind === "%" && a.kind === "" && dimsCompatible(q.dimension, a.dimension)) {
          if (matchesTarget((b.value / 100) * a.base)) return true;
        }
        if (a.kind === "" && b.kind === "") {
          if (allowScale && a.dimension === null && dimsCompatible(q.dimension, b.dimension) && matchesTarget(a.base * b.base)) {
            return true;
          }
          if (allowScale && b.dimension === null && dimsCompatible(q.dimension, a.dimension) && matchesTarget(a.base * b.base)) {
            return true;
          }
          if (allowQuotient && q.dimension === null && dimsCompatible(a.dimension, b.dimension)) {
            if (b.base !== 0 && matchesTarget(a.base / b.base)) return true;
            if (a.base !== 0 && matchesTarget(b.base / a.base)) return true;
          }
        }
      }
    }
  }

  // 4. 3-term sum / average for multi-installment totals or 3-point averages
  if (allowSum || allowAvg) {
    const sameDimOps = operands.filter(
      (c) => c.kind === q.kind && dimsCompatible(q.dimension, c.dimension) && (isPct ? c.value > 0 : c.base > 0),
    );
    if (sameDimOps.length >= 3 && sameDimOps.length <= 12) {
      for (let i = 0; i < sameDimOps.length; i += 1) {
        const av = isPct ? sameDimOps[i]!.value : sameDimOps[i]!.base;
        for (let j = i + 1; j < sameDimOps.length; j += 1) {
          const bv = isPct ? sameDimOps[j]!.value : sameDimOps[j]!.base;
          for (let k = j + 1; k < sameDimOps.length; k += 1) {
            const cv = isPct ? sameDimOps[k]!.value : sameDimOps[k]!.base;
            if (allowSum && matchesTarget(av + bv + cv)) return true;
            if (allowAvg && matchesTarget((av + bv + cv) / 3)) return true;
          }
        }
      }
    }
  }

  return false;
}

/**
 * Whether `q`, a positive figure of `claim` with a loss / decline word in its
 * own clause and no sign of its own, is `context`'s negative figure written
 * the honest way (v31 R-03). Shared by the quote check and the ellipsis check
 * (Codex on #182), so `Operating loss was $1.2 million` accounts for a skipped
 * `($1,200,000)` as it accounts for a quoted one.
 */
export function statedAsLoss(q: Quantity, claim: string, context: readonly Quantity[]): boolean {
  const text = claim.normalize("NFKC");
  const at = q.start !== undefined ? q.start : text.indexOf(q.text);
  const clause = clauseOf(text, q.text, q.start, q.end);
  return (
    q.value > 0 &&
    !(at >= 0 && DESTINATION_BEFORE.test(text.slice(0, at))) &&
    !signedPositive(q.text) &&
    LOSS_DIRECTION.test(clause.replace(BOUND_ROLE, " ")) &&
    statedIn({ ...q, value: -q.value, base: -q.base }, context)
  );
}
