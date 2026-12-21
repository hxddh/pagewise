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
  /**
   * v43: the other reading of an ambiguous slash date — `01/03/2025` is
   * 3 January in the US and 1 March elsewhere. Either reading matches.
   */
  alt?: number;
  /**
   * v43: a bare figure that counts things (`5000 units`, `3000 employees`,
   * `12人`). It never stands for an amount in a unit — `5 kg` is not
   * "5000 units".
   */
  counted?: boolean;
  /** v47: a reading in °F; `base` is in °C. A range's low end converts the same way. A change in °F is not marked. */
  fahrenheit?: boolean;
  /**
   * v44: the period a rate or amount is per — `1.5% per month`, `$500 a
   * year`, `年利率 5%`. Two figures with different periods differ; a figure
   * with none matches either.
   */
  per?: RatePeriod;
  /** v47: a change in basis points, read as percentage points (`rose 200 bps` = 2 points). */
  points?: boolean;
}

export type RatePeriod = "day" | "week" | "month" | "quarter" | "year";

const PERIOD_OF: Record<string, RatePeriod> = {
  day: "day", daily: "day", 日: "day", 天: "day",
  week: "week", weekly: "week", 周: "week",
  month: "month", monthly: "month", mo: "month", 月: "month",
  quarter: "quarter", quarterly: "quarter", 季: "quarter", 季度: "quarter",
  year: "year", yearly: "year", annum: "year", annual: "year", annually: "year", annualized: "year", annualised: "year", yr: "year", 年: "year",
};
/** A period right after a figure (v44): `per month`, `a year`, `/yr`, `p.a.`, `monthly`, `/月`. */
const PER_AFTER_RE =
  /^\s*(?:(?:per|a|an|each|every)\s+(day|week|month|quarter|year|annum)\b|\/\s*(day|week|month|mo|quarter|year|yr)\b|(p\.\s?a\.?)(?!\w)|(daily|weekly|monthly|quarterly|annually|yearly)\b(?!\s+[a-z])|(?:[万亿]?元|美元|欧元|港元)?\s*\/\s*(天|日|周|月|季度?|年)|每(天|日|周|月|季度?|年))/i;
/** A period just before a figure (v44): `monthly fee of $500`, `annual rate of 5%`, `年利率 5%`, `每月 5000 元`. */
const PER_BEFORE_RE =
  /(?:\b(daily|weekly|monthly|quarterly|annual|annuali[sz]ed|yearly)\s+(?:[a-z]+\s+){0,2}(?:of|is|was|at|=)?\s*|每(天|日|周|月|季度?|年)\s*(?:为|是|按|支付|收取)?\s*|(日|月|年)(?:利率|息|费率|租金|租)\s*(?:为|是|按)?\s*)$/i;

function periodAround(before: string, after: string): { per?: RatePeriod; len: number } {
  const a = PER_AFTER_RE.exec(after);
  if (a) {
    const word = (a[1] ?? a[2] ?? (a[3] ? "annum" : undefined) ?? a[4] ?? a[5] ?? a[6] ?? "").toLowerCase();
    const per = PERIOD_OF[word];
    if (per) return { per, len: a[0].length };
  }
  const b = PER_BEFORE_RE.exec(before);
  const word = b ? (b[1] ?? b[2] ?? b[3] ?? "").toLowerCase() : "";
  const per = PERIOD_OF[word];
  return per ? { per, len: 0 } : { len: 0 };
}

/** Nouns of counted things after a bare figure (v43). */
const COUNT_NOUN_RE =
  /^\s*(?:units?|items?|pieces?|pcs\b|employees?|staff|people|persons?|workers?|customers?|clients?|users?|members?|shares?|copies|sites?|stores?|locations?|offices?|branches|vehicles?|devices?|licen[cs]es?|seats?|beds?|patients?|students?|accounts?|orders?|transactions?|cases?|claims?|households?|countries|cities|projects?|products?|SKUs?|人|名|位|个(?!月|工作日|小时|季度)|件|台|套|份|家|辆|张|户|座|间|只|头|部)/i;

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
  // v47: Indian scales (`5 crore` = 50 million, `5 lakh` = 500 thousand).
  crore: 1e7,
  crores: 1e7,
  lakh: 1e5,
  lakhs: 1e5,
  lac: 1e5,
  lacs: 1e5,
};

/** v44: `$5bn`, `$5mn`, `$5mm` — read as `$5` before, and shown so in the reason. */
const SHORT_SCALE: Record<string, number> = {
  bn: 1e9,
  mn: 1e6,
  mm: 1e6,
  tn: 1e12,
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
  [/^(?:元|人民币|rmb\b|cny\b|(?:chinese\s+)?yuan\b|renminbi\b)/i, "yuan", 1],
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
  [/^(?:瑞士法郎|chf\b|(?:swiss\s+)?francs?\b)/i, "chf", 1],
  [/^(?:加元|加拿大元|cad\b|ca\$|c\$)/i, "cad", 1],
  [/^(?:澳元|澳大利亚元|aud\b|au\$|a\$)/i, "aud", 1],
  [/^(?:新元|新加坡元|sgd\b|s\$)/i, "sgd", 1],
  // "won" only as money: not "2019 won the award" (v47).
  [/^(?:韩元|krw\b|(?:korean\s+)?won\b(?!\s+(?:the|a|an|by|over|against|in|at|on|its|their|his|her|our|first|second|third)\b))/i, "krw", 1],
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
  // Temperature (Celsius); Fahrenheit is converted in `push` (v47)
  [/^(?:°\s?C\b|℃|摄氏度|degrees?\s+(?:celsius|centigrade)\b)/i, "temp", 1],
];

/** v47: a Fahrenheit reading, compared as the Celsius it is (`50°F` = `10°C`, not `50°C`). */
const FAHRENHEIT_AFTER_RE = /^\s*(?:°\s?F\b|℉|华氏度?|degrees?\s+fahrenheit\b)/i;

const CN_FOLLOW = /^(?:个?工作日|个月|个?季度|年|周|星期|日|天|个?小时|学时|分钟|秒钟?|毫秒|万亿元|亿元|万元|元|亿美元|万美元|美元|美金|亿欧元|万欧元|欧元|万英镑|英镑|亿港元|亿港币|万港元|万港币|港元|港币|亿日元|万日元|日元|日圆|瑞士法郎|加元|澳元|新元|韩元|卢比|字节|吨|公斤|千克|克|毫克|微克|平方公里|平方千米|公顷|平方米|平米|平方英尺|公里|千米|厘米|毫米|微米|纳米|米|毫升|升|吉瓦|兆瓦|千瓦|瓦特?|千兆赫|兆赫|千赫|赫兹|摄氏度|个?基点|份|次|期|倍|名|台|套|项|人|页|条|款|%)/;
const CN_STANDALONE_SCALE = /^[一二两三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+(?:[百佰千仟万亿])+$/;
const SUFFIX_CURRENCY_RE = /^\s*(?:usd|eur|gbp|rmb|cny|hkd|jpy|chf|cad|aud|sgd|krw|inr|dollars?|euros?|pounds?|yen|rupees?|yuan|renminbi|won|francs?)\b/i;
const EN_WORD_UNIT_FOLLOW =
  /^\s*(?:\(\s*\d+\s*\)\s*)?(?:business\s+days?|calendar\s+days?|years?|months?|quarters?|weeks?|days?|hours?|minutes?|seconds?|percent\b|per\s+cent\b|basis\s+points?\b|bps\b|dollars?|usd\b|euros?|eur\b|pounds?|gbp\b|chf\b|cad\b|aud\b|sgd\b|yuan\b|renminbi\b|francs?\b|million\b|billion\b|thousand\b|crores?\b|lakhs?\b)/i;

function unitAfter(rest: string): [Dimension, number] {
  const r = rest.replace(/^\s+/, "");
  for (const [re, dim, factor] of UNITS) if (re.test(r)) return [dim, factor];
  return [null, 1];
}

function isBasisPointsAfter(rest: string): boolean {
  return /^\s*(?:bps\b|basis\s+points?\b|个?基点)/i.test(rest);
}

/**
 * A change word in the clause around a figure (v47): "rose 200 basis points",
 * 上升200个基点. A change in basis points is a change in percentage points —
 * "rose 200 basis points" is not "rose 2%" — while a level stays a rate
 * ("a fee of 150 bps" is 1.5%). Not a level reached ("rose to 150 bps").
 */
const POINT_CHANGE_RE =
  /\b(?:r[io]se[sn]?|rising|increas\w*|gr[eo]w\w*|gained|fell|fall(?:s|en|ing)?|declin\w*|decreas\w*|dropp?\w*|widen\w*|narrow\w*|expand\w*|improv\w*|deteriorat\w*|up|down|chang\w*|moved?)\b|上升|下降|增加|减少|提高|降低|扩大|收窄|上调|下调|变动|增长|下滑|上涨|下跌/i;
const POINT_CLAUSE_CUT_RE = /[,;:，；：。!?！？\n]|\.(?!\d)/;
/** "to 150 bps", "from about 90°F", 升至约…: a level, with an approximation between (Codex on #254). */
const LEVEL_LEAD_RE =
  /(?:\bto|\bfrom|至|到|从|由)\s*(?:(?:about|approximately|approx\.?|around|roughly|nearly|almost|some|over|under|just|an\s+estimated|estimated|约|大约|近|超过)\s*)*$/i;
/** An approximation between a change word and its figure: "rose about 2%", 上升了约. */
const APPROX_WORDS = String.raw`(?:about|approximately|approx\.?|around|roughly|nearly|almost|some|over|under|just|an\s+estimated|estimated|a\s+further|further|another|了|约|大约|近|超过)`;
/** A change word, or "by", right before the figure (with an approximation between). */
const CHANGE_HEAD_RE = new RegExp(String.raw`(?:(?:${POINT_CHANGE_RE.source})\s*(?:by\s*)?|\bby\s*)(?:${APPROX_WORDS}\s*)*$`, "i");
/** A change named after the figure: "a 200 bps increase", "50 bps higher", "200个基点的增长". */
const CHANGE_TAIL_RE =
  /^\s*(?:bps\b|basis\s+points?\b|个?基点|°\s?F\b|℉|degrees?\s+fahrenheit\b|华氏度?)?\s*的?\s*(?:increases?|decreases?|rises?|gains?|jumps?|climbs?|surges?|declines?|drops?|falls?|dips?|slides?|cuts?|reductions?|swings?|shifts?|moves?|higher|lower|up\b|down\b|changes?|improvements?|deteriorations?|widening|narrowing|expansion|contraction|上升|下降|增长|增加|减少|提高|降低|扩大|收窄|增幅|降幅|涨幅|跌幅|升幅)(?!\s*(?:到|至|\bto\b))/i;
/** The low end of a range written before the figure: "100-", "100 to ", "100至". */
const RANGE_LOW_END_RE = /[-+]?\d[\d.,]*\s*(?:%|bps|basis\s+points?|个?基点|°\s?F|℉)?\s*(?:[-–—~]|\bto\b|至|到)\s*$/i;
/** A conjunction that starts another statement, as `STATEMENT_JOIN_RE` below. */
const STATEMENT_JOIN_ONE_RE = /\b(?:and|but|while|whilst|whereas|although|though)\b|而|但|同时|并且|、/gi;
function inPointChangeClause(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 80), start);
  const cut = Math.max(...[...before.matchAll(new RegExp(POINT_CLAUSE_CUT_RE.source, "g"))].map((m) => m.index! + 1), 0);
  let head = before.slice(cut);
  // Only the figure's own statement: "was 90°F and pressure increased" is a reading (Codex on #254).
  const joins = [...head.matchAll(STATEMENT_JOIN_ONE_RE)];
  if (joins.length > 0) head = head.slice(joins.at(-1)!.index! + joins.at(-1)![0].length);
  // The high end of a range is read as its low end is: "rose 100-200 bps", "rose 100 to 200 bps".
  head = head.replace(RANGE_LOW_END_RE, "");
  // "from 150 bps", "to about 200 bps": a level, whatever follows.
  if (LEVEL_LEAD_RE.test(head)) return false;
  const after = text.slice(end, end + 80);
  const tailCut = POINT_CLAUSE_CUT_RE.exec(after);
  const tail = tailCut ? after.slice(0, tailCut.index) : after;
  // A change only where the wording says so, right at the figure: "rose 200 bps",
  // "widened by 50 bps", "a 200 bps increase". Anything else — "rose to", "from",
  // "above", "below", "was", "at" — is a level or a reading (Codex on #254).
  return CHANGE_HEAD_RE.test(head) || CHANGE_TAIL_RE.test(tail);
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

const CN_SCALE_OF: Record<string, number> = { 百: 100, 千: 1e3, 万: 1e4, 亿: 1e8, 兆: 1e12 };
const NUMBER_RE =
  /(?:([+\-\u2212\u2013])(?=\S))?(?:(USD|US\$|HK\$|HKD|JPY|EUR|GBP|CHF|CAD|CA\$|C\$|AUD|AU\$|A\$|SGD|S\$|KRW|INR|RMB|CNY|人民币|[$€£¥￥₩₹])\s*)?(?:([+\-\u2212\u2013])(?=\d))?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*((?:[百千](?=[万亿]))?(?:万亿|[万亿])(?!元)|[百千](?=[万亿]?(?:元|美元|欧元|英镑|港元|港币|日元))|[百千](?![万亿\d零〇一二两三四五六七八九十百千米克瓦赫兆分]))|\s+(thousand|million|billion|trillion|crores?|lakhs?|lacs?)\b|(\s?(?:bn|mn|tn)|mm|MM|[kKmMbBtT])\b)?\s*(%|‰|‱|percent\b|per\s+cent\b)?/gi;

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

const pricedAt = (all: string, at: number, len: number) =>
  CURRENCY_BEFORE_RE.test(all.slice(Math.max(0, at - 4), at)) ||
  CURRENCY_AFTER_RE.test(all.slice(at + len, at + len + 8));

/**
 * Currencies conventionally written with a dot for thousands. `$0.125` or
 * `£1.375` per share is a decimal (dividends and unit prices go to three
 * places), so only these make a lone `x.xxx` read as grouping (Codex on #226).
 */
const CONTINENTAL_BEFORE_RE = /(?:EUR|CHF|SEK|NOK|DKK|PLN|€)\s?$/i;
const CONTINENTAL_AFTER_RE = /^\s?(?:EUR|CHF|SEK|NOK|DKK|PLN|euros?|€)/i;

const continentalPricedAt = (all: string, at: number, len: number) =>
  CONTINENTAL_BEFORE_RE.test(all.slice(Math.max(0, at - 4), at)) ||
  CONTINENTAL_AFTER_RE.test(all.slice(at + len, at + len + 8));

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
  return withoutReferences(joinSpaceGroups(input).normalize("NFKC"));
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
        : periodAround(text.slice(Math.max(0, start - 32), start), text.slice(end, end + 24));
    takenAt.fill(1, Math.max(0, start), Math.min(end + period.len, takenAt.length));
    if (!kind && isBasisPointsAfter(rest)) {
      // v47: a change in basis points is in percentage points, which are bare figures.
      [value, kind] = [value / 100, inPointChangeClause(text, start, end) ? "" : "%"];
      if (!kind) {
        out.push({
          value,
          kind,
          dimension: null,
          base: value,
          text: shown.slice(start, end + period.len).trim(),
          start,
          end: end + period.len,
          points: true,
          ...(period.per ? { per: period.per } : {}),
        });
        return;
      }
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
    const fahrenheit = !kind && dimension === null && forcedDim === null && FAHRENHEIT_AFTER_RE.test(rest);
    if (fahrenheit) dimension = "temp";
    const fahrenheitChange = fahrenheit && inPointChangeClause(text, start, end);
    out.push({
      value,
      kind,
      dimension,
      // A change in °F is a change in size only (5/9 °C a degree); a reading is offset by 32.
      base: fahrenheit ? (fahrenheitChange ? (value * 5) / 9 : ((value - 32) * 5) / 9) : value * factor,
      text: shown.slice(start, end + period.len).trim(),
      start,
      end: end + period.len,
      ...(fahrenheit && !fahrenheitChange ? { fahrenheit: true } : {}),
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
  // `三年半`, `18个月半`, `半年`. Anchored on the unit-and-半 itself and read
  // backwards for its number (v43): the old `(\d+|[一二…]+)?\s*(个月|年)半`
  // let every numeral of a long run start a match of its own, which took
  // seconds on a page of numerals.
  for (const m of text.matchAll(/(个月|年)半|半\s*(个月|年)/g)) {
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
        /^(?:bn|mn|tn)$/i.test(shortScale);
      if (prefixDim !== null || SUFFIX_CURRENCY_RE.test(text.slice(end, end + 16)) || unambiguousStandalone) {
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
    let afterRaw = text.slice(end, end + 32);
    if (!EN_WORD_UNIT_FOLLOW.test(afterRaw)) {
      // v43: the low end of a worded range takes the unit of its high end —
      // "five to ten years" is 5–10 years, as `5-10 years` is.
      const range = new RegExp(`^\\s*(?:to|or|through|-|–)\\s*${EN_WORD_RE.source}`, "i").exec(afterRaw);
      const tail = range ? text.slice(end + range[0].length, end + range[0].length + 32) : "";
      if (!range || !EN_WORD_UNIT_FOLLOW.test(tail)) continue;
      afterRaw = tail;
    }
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
    if (a.kind !== "" || a.dimension !== null || a.points) continue;
    if (b.kind === "" && b.dimension === null && !b.points) continue;
    const aAt = a.start ?? text.indexOf(a.text);
    const aEnd = a.end ?? (aAt >= 0 ? aAt + a.text.length : -1);
    const bAt = b.start ?? (aEnd >= 0 ? text.indexOf(b.text, aEnd) : -1);
    if (aAt < 0 || aEnd < 0 || bAt < 0) continue;
    const between = text.slice(aEnd, bAt);
    if (/^\s*(?:[-–—~]|至|到|\bto\b|\band\b)\s*$/i.test(between)) {
      if (b.points) {
        // "100-200 bps" in a change clause: both ends are points (v47).
        a.value /= 100;
        a.base = a.value;
        a.points = true;
      } else if (b.kind !== "") {
        a.kind = b.kind;
        // Match b's scaling (e.g. `‰` already divided by 10, `bps` divided by 100)
        if (b.text.includes("‰")) a.value /= 10;
        else if (b.text.includes("‱")) a.value /= 100;
        else if (isBasisPointsAfter(text.slice(bAt + b.text.length, bAt + b.text.length + 18))) a.value /= 100;
        a.base = a.value;
      } else if (b.dimension !== null && b.value !== 0 && /^\d/.test(b.text)) {
        // Only a unit written after the high end is shared (v44): in "$8
        // million in 2023 and $10 million", `$` is the second figure's own.
        a.dimension = b.dimension;
        if (b.fahrenheit) {
          // "32 to 50°F": the offset applies to both ends, not a ratio (v47).
          a.fahrenheit = true;
          a.base = ((a.value - 32) * 5) / 9;
        } else {
          const factor = b.base / b.value;
          a.base = a.value * factor;
        }
      }
    }
  }

  return out;
}

function same(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

const CURRENCY_DIMS = new Set<Dimension>(["yuan", "usd", "eur", "gbp", "hkd", "jpy", "chf", "cad", "aud", "sgd", "krw", "inr"]);

/** A bare four-digit calendar year as written (`2024`), not `2,024` nor `2024.0`. */
export const isBareYear = (c: Quantity) =>
  c.kind === "" && c.value >= 1900 && c.value <= 2100 && /^(?:FY\s*)?\d{4}$/i.test(c.text.trim());

export function statedIn(q: Quantity, context: readonly Quantity[]): boolean {
  return context.some((c) => {
    if (c.kind !== q.kind) return false;
    if (q.per && c.per && q.per !== c.per) return false;
    // A change in basis points is in percentage points, never an amount in a unit
    // ("rose 200 bps" is not "$2"; Codex on #254).
    if ((q.points || c.points) && (q.dimension !== null || c.dimension !== null)) return false;
    if (q.dimension === "date" || c.dimension === "date") {
      if (q.dimension !== "date" || c.dimension !== "date") return false;
      const qs = q.alt !== undefined ? [q.base, q.alt] : [q.base];
      const cs = c.alt !== undefined ? [c.base, c.alt] : [c.base];
      return qs.some((a) => cs.some((b) => same(a, b)));
    }
    if (q.dimension !== null && c.dimension !== null) {
      return q.dimension === c.dimension && same(c.base, q.base);
    }
    if (q.dimension !== null) {
      // v43: a bare passage figure stands for a claim's amount in a unit only
      // as the same number (its unit may be the passage's implicit one) — never
      // as a year (`dated 2024` is not `$2,024`), never as a count (`5000
      // units` is not `5 kg`), and never through the claim's unit conversion
      // (`3000 employees` is not `3 km`). A currency's scale words are scales
      // of the same unit, so `5万元` is still a bare `50,000`.
      if (c.counted || isBareYear(c)) return false;
      if (same(c.value, q.value)) return true;
      return CURRENCY_DIMS.has(q.dimension) && same(c.base, q.base);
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

/**
 * `clauseOf` for many figures of one text (v43): the clause boundaries are
 * found once, and each figure's clause by binary search. Calling `clauseOf`
 * per figure walked the text from each one, quadratic on a table of figures
 * with no punctuation between them.
 */
function clauseFinder(text: string): (start: number, end: number) => string {
  const BOUNDARY = /[,;:，；：。!?！？\n]/;
  const cuts: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (BOUNDARY.test(ch) || (ch === "." && (!/\d/.test(text[i - 1] ?? "") || !/\d/.test(text[i + 1] ?? "")))) cuts.push(i);
  }
  const firstCutAtOrAfter = (pos: number) => {
    let lo = 0;
    let hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cuts[mid]! < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return (start, end) => {
    const k = firstCutAtOrAfter(start);
    const from = k > 0 ? cuts[k - 1]! + 1 : 0;
    const e = firstCutAtOrAfter(end);
    const to = e < cuts.length ? cuts[e]! : text.length;
    return text.slice(from, to);
  };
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

/**
 * A two-digit fiscal year written out (v47): `FY24` → `FY2024`, `FY'99` →
 * `FY1999`, so the number, year and period checks read it as the year it is.
 */
export function withFullFiscalYears(text: string): string {
  return text.replace(/\b(FY\s*)['’]?(\d{2})\b(?![-–/.]\d)/gi, (_, fy: string, yy: string) => `${fy}${Number(yy) < 70 ? "20" : "19"}${yy}`);
}

export function unstatedQuantities(rawClaim: string, rawContext: string): Quantity[] {
  const claim = withFullFiscalYears(rawClaim);
  const context = withFullFiscalYears(rawContext);
  const ctx = quantities(context, { implicit: true });
  // Financial tables often declare units once in a banner (`(in $ millions)`,
  // `单位：万元`) and print bare numbers in cells (`42.5`). Project bare non-year
  // cell numbers through any banner scale present in the passage, while honoring
  // per-share / EPS rows (`except per share amounts`) so they stay unscaled (41.0).
  const banners = extractTableBannerScales(context);
  if (banners.length > 0) {
    const rowContext = context.normalize("NFKC").replace(BANNER_EXCEPT_RE, (m) => " ".repeat(m.length));
    const clauseAt = clauseFinder(rowContext);
    const baseLen = ctx.length;
    const yearLike = (q: Quantity) =>
      q.kind === "" &&
      q.dimension === null &&
      Number.isInteger(q.value) &&
      q.value >= 1900 &&
      q.value <= 2099 &&
      !q.text.includes(".") &&
      !q.text.includes(",");
    // v43: a year-like cell is an amount when a bare non-year figure sits right
    // beside it in the same row (`Revenue 1950 1800` under `(in $ millions)`);
    // a header run of years (`2024 2025`) stays years.
    const placed = ctx.slice(0, baseLen).filter((q) => q.start !== undefined).sort((a, b) => a.start! - b.start!);
    const dataYears = new Set<Quantity>();
    placed.forEach((q, k) => {
      if (!yearLike(q)) return;
      const besideData = [placed[k - 1], placed[k + 1]].some((n) => {
        if (!n || n.kind !== "" || n.dimension !== null || yearLike(n)) return false;
        const gap = n.start! > q.start! ? rowContext.slice(q.end, n.start) : rowContext.slice(n.end, q.start);
        // Same row only: a header line of years over a line of figures is not
        // a data row (Codex on #226). Spans can take trailing whitespace, so
        // the whole stretch from one figure to the other is checked for a break.
        const from = Math.min(q.start!, n.start!);
        const to = Math.max(q.end!, n.end!);
        if (/[\n\r\u2028\u2029]/.test(rowContext.slice(from, to).trimEnd())) return false;
        return /^[\s|]*$/.test(gap);
      });
      if (besideData) dataYears.add(q);
    });
    for (let i = 0; i < baseLen; i += 1) {
      const q = ctx[i]!;
      if (q.kind !== "" || q.dimension !== null) continue;
      if (yearLike(q) && !dataYears.has(q)) continue;
      const localClause = q.start !== undefined && q.end !== undefined ? clauseAt(q.start, q.end) : rowContext;
      if (PER_SHARE_ROW_RE.test(localClause)) continue;
      for (const b of banners) {
        const scaled = q.value * b.scale;
        ctx.push({
          value: scaled,
          kind: "",
          dimension: b.dimension,
          base: scaled,
          text: q.text,
          ...(q.start !== undefined ? { start: q.start, end: q.end } : {}),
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
  const profitIn = profitFigures(context, ctx);
  const lossIn = lossFigures(context, ctx);
  const claimQs = quantities(claim);
  return claimQs.filter((q) => {
    const own = inNamedCurrency(q, claim, claimQs, ctx);
    return (
      (!statedIn(q, own) && !statedAsLoss(q, claim, own) && !statedAsDerived(q, claim, own, context)) ||
      lossStatedAsProfit(q, claim, ctx, profitIn) ||
      profitStatedAsLoss(q, claim, ctx, lossIn)
    );
  });
}

/** A currency named in words or signs (v47), by the dimension it is, or "other" for one this file has none for. */
const CURRENCY_NAMES: Array<[RegExp, Dimension | "other"]> = [
  // Qualified dollars first (Codex on #254): "Canadian dollars" is not the US dollar.
  [/\bC\$|\bCA\$|\bCAD\b|\bcanadian\s+dollars?\b|加元|加币/i, "cad"],
  [/\bA\$|\bAU\$|\bAUD\b|\baustralian\s+dollars?\b|澳元|澳币/i, "aud"],
  [/\bS\$|\bSGD\b|\bsingapore\s+dollars?\b|新加坡元|新元/i, "sgd"],
  [/\b(?:new\s+zealand|taiwan(?:ese)?|NT|jamaican|bahamian|fijian|zimbabwe(?:an)?|namibian|liberian|guyanese|barbados|belize|brunei|trinidad\s+and\s+tobago|east\s+caribbean)\s+dollars?\b|新台币|纽元/i, "other"],
  [/US\$|\bUSD\b|(?<!\b(?:canadian|australian|singapore|hong\s+kong|new\s+zealand|taiwan(?:ese)?|NT|jamaican|bahamian|fijian|zimbabwe(?:an)?|namibian|liberian|guyanese|barbados|belize|brunei|tobago|caribbean)\s+)\b(?:US\s+|U\.S\.\s+|american\s+)?dollars?\b|美元|美金/i, "usd"],
  [/€|\bEUR\b|\beuros?\b|欧元/i, "eur"],
  [/£|\bGBP\b|\bpounds?(?:\s+sterling)?\b|\bsterling\b|英镑/i, "gbp"],
  [/HK\$|\bHKD\b|\bhong\s+kong\s+dollars?\b|港元|港币/i, "hkd"],
  [/\bJPY\b|\byen\b|日元|日圆/i, "jpy"],
  [/\bRMB\b|\bCNY\b|\byuan\b|\brenminbi\b|人民币|(?<![美欧日韩港加澳新])元/i, "yuan"],
  [/\bCHF\b|\bfrancs?\b|瑞士法郎/i, "chf"],
  [/\bKRW\b|₩|\bwon\b(?=\s*[.,;:)]|\s*$)|韩元/i, "krw"],
  [/\bINR\b|₹|\brupees?\b|卢比/i, "inr"],
  [/\b(?:pesos?|rubles?|roubles?|lira|lire|kronor|krona|kroner|krone|rand|baht|ringgit|rupiah|dirhams?|riyals?|rials?|shekels?|zloty|zlotys|forints?|hryvnias?|naira|lei)\b|卢布|比索|里拉|克朗|兰特|泰铢|林吉特/i, "other"],
];

/**
 * The passage figures a bare claim figure can stand for (v47): when its own
 * clause names a currency ("10 million pesos", "revenue in yuan was 10
 * million"), a passage amount in another currency is not it. Left alone when
 * another figure in the clause carries the currency — "$5 million and 10
 * million units" names dollars for the first figure only.
 */
function inNamedCurrency(q: Quantity, claim: string, claimQs: readonly Quantity[], ctx: readonly Quantity[]): readonly Quantity[] {
  if (q.kind !== "" || q.dimension !== null || q.counted || bareYear(q) || q.start === undefined) return ctx;
  const text = prepareText(claim);
  const clause = clauseOf(text, q.text, q.start, q.end);
  const named = new Set(CURRENCY_NAMES.filter(([re]) => re.test(clause)).map(([, dim]) => dim));
  if (named.size === 0) return ctx;
  const from = text.indexOf(clause);
  const to = from + clause.length;
  if (claimQs.some((o) => o !== q && o.start !== undefined && o.start >= from && o.start < to && CURRENCY_DIMS.has(o.dimension))) return ctx;
  return ctx.filter((c) => !CURRENCY_DIMS.has(c.dimension) || named.has(c.dimension));
}

/** A loss in words (v44): not a decline, which a profit can have. */
const LOSS_WORD_RE = /\b(?:loss(?:es)?|lost|deficit)\b|亏损|净亏/i;
const PROFIT_WORD_RE = /\b(?:net\s+income|net\s+profit|net\s+earnings|profits?|earnings|income)\b|净利润|利润|盈利|净收益/i;

/** A sign in words (v44): "negative $5 million", 负500万 — a profit word over it is a loss (Codex on #229). */
const NEGATIVE_WORD_RE = /\b(?:negative|minus)\b|负(?=\s*[\d$¥￥(（-]|值|数)/i;

/** A denial in the claim's clause (v44): "did not record a loss" asserts no loss (Codex on #229). */
const LOSS_DENIED_RE = /\b(?:not|no|never|neither|nor|without|didn't|doesn't|wasn't|isn't)\b|未|没有|不是|并非|无/i;

/** A money amount (v44): only money has a profit or loss sign, not "200 customers" (Codex on #229). */
const MONEY_RE = /[$€£¥￥₩₹]|\b(?:USD|EUR|GBP|RMB|CNY|JPY|CHF|KRW|INR|HKD|dollars?|euros?|pounds?|yuan|renminbi|yen|won|francs?|rupees?)\b|元/i;

/** A bare calendar year (v44): `2024` is when, not how much, so it has no sign (Codex on #229). */
function bareYear(q: Quantity): boolean {
  return (
    q.kind === "" &&
    (q.dimension === null || q.dimension === "date") &&
    Number.isInteger(q.value) &&
    q.value >= 1900 &&
    q.value <= 2099 &&
    /^\d{4}$/.test(q.text.trim())
  );
}

/** The positive figures of `context` whose own clause names a profit and no loss (v44). */
function profitFigures(context: string, ctx: readonly Quantity[]): Set<Quantity> {
  const out = new Set<Quantity>();
  if (!PROFIT_WORD_RE.test(context)) return out;
  const clauseAt = clauseFinder(prepareText(context));
  for (const c of ctx) {
    if (c.start === undefined || c.end === undefined || c.value <= 0 || c.kind !== "") continue;
    const clause = clauseAt(c.start, c.end);
    if (PROFIT_WORD_RE.test(clause) && !LOSS_WORD_RE.test(clause) && !NEGATIVE_WORD_RE.test(clause)) out.add(c);
  }
  return out;
}

/** A charge against a profit (v47): a figure beside one is not the profit itself. */
const CHARGE_WORD_RE = /\b(?:impairments?|charges?|expenses?|write-?(?:downs?|offs?)|costs?|provisions?|tax(?:es)?)\b|减值|费用|成本|计提|税/i;

/** The positive figures of `context` whose own clause names a loss and no profit (v47). */
function lossFigures(context: string, ctx: readonly Quantity[]): Set<Quantity> {
  const out = new Set<Quantity>();
  if (!LOSS_WORD_RE.test(context)) return out;
  const clauseAt = clauseFinder(prepareText(context));
  for (const c of ctx) {
    if (c.start === undefined || c.end === undefined || c.value <= 0 || c.kind !== "") continue;
    const clause = clauseAt(c.start, c.end);
    if (LOSS_WORD_RE.test(clause) && !PROFIT_WORD_RE.test(clause) && !LOSS_DENIED_RE.test(clause)) out.add(c);
  }
  return out;
}

/**
 * The mirror of `lossStatedAsProfit` (v47): "Net income was $3 million" over
 * "Net loss was $3 million". Held only when the claim's clause says profit and
 * not loss, and every match in the passage is a loss.
 */
function profitStatedAsLoss(q: Quantity, claim: string, ctx: readonly Quantity[], lossIn: ReadonlySet<Quantity>): boolean {
  if (lossIn.size === 0 || q.kind !== "" || q.value <= 0 || bareYear(q)) return false;
  const around = q.start !== undefined && q.end !== undefined ? claim.normalize("NFKC").slice(Math.max(0, q.start - 1), q.end + 3) : q.text;
  if (!MONEY_RE.test(around)) return false;
  const clause = clauseOf(claim.normalize("NFKC"), q.text, q.start, q.end);
  if (!PROFIT_WORD_RE.test(clause) || LOSS_WORD_RE.test(clause) || NEGATIVE_WORD_RE.test(clause) || LOSS_DENIED_RE.test(clause)) return false;
  // "Operating income included a $3 million impairment": the figure is a charge against the profit, not the profit.
  if (CHARGE_WORD_RE.test(clause)) return false;
  const matches = ctx.filter((c) => statedIn(q, [c]));
  return matches.length > 0 && matches.every((c) => lossIn.has(c));
}

/**
 * Whether `q` is a figure the claim calls a loss that `context` states only as
 * a profit (v44): "Net loss was $5 million" over "Net income was $5 million".
 * v31 excused a loss word against a negative figure; nothing caught the
 * reverse. Held only when the claim's clause says loss and not profit, and
 * every match in the passage is a profit — "net income (loss)" is neither.
 */
function lossStatedAsProfit(q: Quantity, claim: string, ctx: readonly Quantity[], profitIn: ReadonlySet<Quantity>): boolean {
  if (profitIn.size === 0 || q.kind !== "" || q.value <= 0 || signedPositive(q.text) || bareYear(q)) return false;
  const around = q.start !== undefined && q.end !== undefined ? claim.normalize("NFKC").slice(Math.max(0, q.start - 1), q.end + 3) : q.text;
  if (!MONEY_RE.test(around)) return false;
  const clause = clauseOf(claim.normalize("NFKC"), q.text, q.start, q.end);
  if (!LOSS_WORD_RE.test(clause) || PROFIT_WORD_RE.test(clause) || LOSS_DENIED_RE.test(clause)) return false;
  const matches = ctx.filter((c) => statedIn(q, [c]));
  return matches.length > 0 && matches.every((c) => profitIn.has(c));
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
  /\b(?:net\s+(?:change|increase|decrease|gain|loss|difference)|difference(?:\s+of)?|delta|spread|grew\s+by|rose\s+by|increased\s+by|up\s+by|fell\s+by|dropped\s+by|declined\s+by|decreased\s+by|down\s+by|increase\s+of|decrease\s+of|decline\s+of|higher\s+by|lower\s+by)\b|差额|相差|净增|净减|净额|增长(?:了)?|增加(?:了)?|上升(?:了)?|下降(?:了)?|减少(?:了)?|涨幅|跌幅|增幅|降幅/i;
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
 * Words that say nothing about WHAT a figure measures (v43): function words,
 * the arithmetic and direction cues themselves, periods, units and scales.
 * What is left of a claim's clause is its subject — "revenue", "net income",
 * "Asia", "fee" — and a passage figure is an operand of the claim only when
 * the words labelling it share that subject.
 */
const SUBJECT_STOP = new Set(
  (
    "a an the of in on at to from by for with and or as was were is are be been being has have had its it this that these those " +
    "than then which who whose per vs versus compared against over under about approximately around roughly nearly almost some all " +
    "each every both either our their his her we they us company group year years yearly annual annually month months quarter quarters " +
    "fiscal fy period periods prior previous last current next first second third fourth half h1 h2 q1 q2 q3 q4 metric metrics item " +
    "grew grow grows growth rose rise rises risen increase increased increases increasing decrease decreased decreases decreasing fell " +
    "fall falls fallen decline declined declines declining dropped drop drops up down higher lower gain gained reached reach amounted " +
    "amount amounts totaled totalled total totals totaling totalling combined sum altogether aggregate average mean difference delta " +
    "spread gap change changed changes yoy qoq percent percentage point points pp pts bps basis share shares proportion ratio represented " +
    "represents representing accounted account accounts times multiple fold more less respectively stood came only just new end ended " +
    "million millions billion billions thousand thousands mn bn usd eur gbp dollar dollars euro euros rmb cny yuan value figure " +
    "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
    "while whereas also same other by when after before since during respectively"
  ).split(" "),
);
/** Same measure, different word (v43). */
const SUBJECT_SYNONYM: Record<string, string> = {
  sale: "revenue",
  turnover: "revenue",
  income: "profit",
  earning: "profit",
  expense: "cost",
  expenditure: "cost",
  spending: "cost",
  营收: "revenue",
  收入: "revenue",
  销售: "revenue",
  利润: "profit",
  净利: "profit",
  毛利: "profit",
  成本: "cost",
  费用: "cost",
};
/** CJK bigrams that are cues or generic, not subjects (v43). */
const CJK_STOP = new Set(
  "增长 增加 上升 下降 减少 同比 环比 合计 总计 共计 总共 平均 均值 占比 比重 比例 比率 年度 本年 上年 去年 今年 期间 金额 人民 民币 万元 亿元 百分 分点 达到 约为 分别 相比 较上 实现 其中 以上 以下 涨幅 跌幅 增幅 降幅 差额 相差 净增 净减 净额".split(
    " ",
  ),
);
/** The measure a part is a share OF, by default (v43). */
const WHOLE_WORDS = new Set(["revenue", "total", "合计", "总计", "总额"]);
const PART_WHOLE_CUE_WORDS = new Set(["margin", "利率", "润率", "毛利率", "净利率", "利润率"]);

function stemWord(w: string): string {
  let s = w.toLowerCase().replace(/['’]s$/, "");
  if (s.length > 4 && s.endsWith("ies")) s = `${s.slice(0, -3)}y`;
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  return SUBJECT_SYNONYM[s] ?? s;
}

/** The subject words of `text`: Latin words stemmed, CJK as bigrams (v43). */
function subjectWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.normalize("NFKC").matchAll(/[A-Za-z][A-Za-z&'’]*|[一-鿿]+/g)) {
    const w = m[0];
    if (/[一-鿿]/.test(w)) {
      for (let i = 0; i + 1 < w.length; i += 1) {
        const bi = w.slice(i, i + 2);
        if (CJK_STOP.has(bi)) continue;
        out.add(bi);
        const syn = SUBJECT_SYNONYM[bi];
        if (syn) out.add(syn);
        if (bi === "净利") out.add("net");
        if (bi === "毛利") out.add("gross");
      }
      continue;
    }
    const s = stemWord(w);
    // Single letters are item names (`Fee A`, `Tranche B`), not what is measured.
    if (s.length < 2) continue;
    if (SUBJECT_STOP.has(s) || SUBJECT_STOP.has(w.toLowerCase())) continue;
    out.add(s);
  }
  return out;
}

const overlapCount = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  let n = 0;
  for (const w of a) if (b.has(w)) n += 1;
  return n;
};

/** Nouns that name a measure (stemmed, after `SUBJECT_SYNONYM`). */
const MEASURE_WORDS = new Set(
  (
    "revenue cost profit margin tax price fee rate debt cash asset liability equity dividend interest salary wage rent deposit " +
    "capex ebitda ebit ep r&d sg&a headcount employee unit volume payment penalty premium loss saving budget spend " +
    "营收 收入 利润 成本 费用 税费 毛利 净利 现金 资产 负债 股息 利息 租金 押金 价格 费率"
  ).split(" "),
);

/**
 * How well a figure's label names `subject`: each shared word counts, and
 * each OTHER measure the label names counts a little against — `Revenue`
 * names "revenue" better than `Cost of sales` does, `Net income` names "net
 * income" better than `Gross profit` (v43). Zero when nothing is shared.
 */
const labelScore = (label: ReadonlySet<string>, subject: ReadonlySet<string>) => {
  const shared = overlapCount(label, subject);
  if (shared === 0) return 0;
  let otherMeasures = 0;
  for (const w of label) if (!subject.has(w) && MEASURE_WORDS.has(w)) otherMeasures += 1;
  return shared * 10 - otherMeasures;
};

/** Sorted cut positions of `re` in `text`, and the index of the span a position falls in (v43). */
function spanIndexer(text: string, isCut: (i: number) => boolean): (pos: number) => number {
  const cuts: number[] = [];
  for (let i = 0; i < text.length; i += 1) if (isCut(i)) cuts.push(i);
  return (pos) => {
    let lo = 0;
    let hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cuts[mid]! < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

const isSentenceCut = (text: string, i: number) => {
  const ch = text[i]!;
  if (/[!?。！？\n]/.test(ch)) return true;
  return ch === "." && !/\d/.test(text[i + 1] ?? "") && /\s|$/.test(text[i + 1] ?? "");
};

const YEAR_AT_RE = /(?<![\d.,])((?:19|20)\d{2})(?![\d.,]\d|\d)/g;
const TRAILING_YEAR_RE = /^\s*(?:in|for|during|of|\(|,)?\s*(?:FY\s*)?((?:19|20)\d{2})(?!\d)/i;

interface Operand {
  q: Quantity;
  label: Set<string>;
  year: number | null;
  /** Reading order. */
  order: number;
  sentence: number;
}

/**
 * The passage figures a derived claim may compute from, each with the words
 * that label it and the year bound to it (v43).
 *
 * A figure's label is the text between it and the figure before it, cut at
 * the start of its sentence — `Net income $60M`, `; 2025 $120M` — and when
 * that text names nothing (`; 2025`, ` and `, ` to `) it inherits the label of
 * the figure before: `Revenue 2024 $100M; 2025 $120M` labels both `revenue`.
 *
 * A figure's year is the one written right after it (`$100M in 2024`,
 * `$100M (2024)`) or else the last one in its own label (`Revenue 2024 $100M`,
 * `2025 revenue was $120M`) — never a year of another sentence ("Report dated
 * 2025 covering 2024.") nor one of a header run of years (`2024 2025`), which
 * belongs to columns, not to any one figure.
 */
function placeOperands(text: string, context: readonly Quantity[]): { ops: Operand[]; descendingHeader: boolean } {
  const isYearQ = (c: Quantity) => c.kind === "" && /^(?:19|20)\d{2}$/.test(c.text.trim());
  const placed = context
    .filter((c) => c.start !== undefined && c.end !== undefined && !SKIP_DERIVED_DIM.has(c.dimension))
    .sort((a, b) => a.start! - b.start! || (a.dimension === null ? -1 : 1));
  const sentenceAt = spanIndexer(text, (i) => isSentenceCut(text, i));

  // Years in a header run (two or more years with only spaces / bars between).
  const yearsAt = [...text.matchAll(YEAR_AT_RE)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, y: Number(m[1]) }));
  const inRun = new Set<number>();
  let descendingHeader = false;
  for (let k = 0; k + 1 < yearsAt.length; k += 1) {
    const a = yearsAt[k]!;
    const b = yearsAt[k + 1]!;
    if (/^[\s|]*(?:FY\s*)?$/i.test(text.slice(a.end, b.at))) {
      inRun.add(a.at);
      inRun.add(b.at);
      if (a.y > b.y) descendingHeader = true;
    }
  }

  const ops: Operand[] = [];
  const seen = new Set<string>();
  let prevEnd = 0;
  let prevLabel = new Set<string>();
  let lastStart = -1;
  let segStart = 0;
  for (const c of placed) {
    if (isYearQ(c)) continue;
    // `H1`, `Q3`, `FY24`, `R2`: a digit glued to a letter names a period or an item, not an amount.
    if (/[A-Za-z]/.test(text[c.start! - 1] ?? "")) continue;
    if (c.start! !== lastStart) {
      segStart = Math.min(prevEnd, c.start!);
      const seg = text.slice(segStart, c.start!);
      let cut = -1;
      for (let i = seg.length - 1; i >= 0; i -= 1) {
        if (isSentenceCut(seg, i)) {
          cut = i;
          break;
        }
      }
      const own = subjectWords(seg.slice(cut + 1));
      // A label that names nothing (`; 2025`, ` and `, ` to `) inherits the one before.
      if (own.size > 0) prevLabel = own;
      lastStart = c.start!;
      prevEnd = Math.max(prevEnd, c.end!);
    }
    const key = `${c.kind}|${c.dimension ?? ""}|${c.base}|${c.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let year: number | null = null;
    const trailing = TRAILING_YEAR_RE.exec(text.slice(c.end!, c.end! + 16));
    if (trailing && !inRun.has(c.end! + trailing[0].length - 4)) year = Number(trailing[1]);
    if (year === null) {
      const sentenceStart = sentenceAt(c.start!);
      for (const y of yearsAt) {
        if (y.end > c.start!) break;
        if (y.at < segStart || inRun.has(y.at) || sentenceAt(y.at) !== sentenceStart) continue;
        year = y.y;
      }
    }
    ops.push({ q: c, label: prevLabel, year, order: c.start!, sentence: sentenceAt(c.start!) });
    if (ops.length >= 48) break;
  }
  return { ops, descendingHeader };
}

/**
 * Verify a 1-step derived figure (`a + b`, `a - b`, `a + b + c`, `(b - a) / a`,
 * `a / b`, `a × b`, part / whole, or average) strictly for the arithmetic
 * operation explicitly announced by the figure's own clause (42.0), and only
 * over passage figures that are about what the claim is about (v43).
 *
 * v42 tried every pair of up to 24 passage figures under every operation its
 * cue allowed, and on a realistic income statement a random wrong ratio or
 * growth figure came out "derived" a third of the time (R&D / revenue read as
 * net margin). Now:
 * - every operand must carry the claim's subject in its label, and only the
 *   best-labelled figures count ("net income" over "gross profit" for a net
 *   figure);
 * - a margin / share is a part whose label names the claim's part (net, gross,
 *   Asia) over a whole labelled revenue or total (or the noun after "of");
 * - an average is the mean of ALL the subject's figures, not of a chosen pair;
 * - a change runs from the earlier to the later figure by the years bound to
 *   each (see `placeOperands`), else in reading order (reversed under a
 *   descending header run of years);
 * - a plain total or a non-directional difference may take the other figures
 *   of a sentence that names the subject ("Base fee is $120 and onboarding is
 *   $80": combined fees $200).
 */
export function statedAsDerived(
  q: Quantity,
  claim: string,
  context: readonly Quantity[],
  contextText?: string,
): boolean {
  if (SKIP_DERIVED_DIM.has(q.dimension)) return false;
  if (contextText === undefined) return false;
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

  // The claim's subject: its figure's clause, or the whole sentence when the
  // clause names nothing ("…, up from $100.0M").
  const sansFigures = (s: string) => s.replace(/\d[\d,.]*/g, " ");
  let subject = subjectWords(sansFigures(clause));
  if (subject.size === 0) subject = subjectWords(sansFigures(text));
  if (subject.size === 0) return false;

  const ctxText = prepareText(contextText);
  const { ops, descendingHeader } = placeOperands(ctxText, context);
  if (ops.length < 2) return false;
  // A claim about one year computes from that year's figures (`Net margin
  // was 12.1% in 2025`); a change ends in it.
  const claimYears = [
    ...new Set(quantities(text).filter((c) => c.dimension === null && isBareYear(c)).map((c) => c.value)),
  ];
  const claimYear = claimYears.length === 1 ? claimYears[0]! : null;
  const inClaimYear = (o: Operand) => claimYear === null || o.year === null || o.year === claimYear;

  const bestLabelled = (pool: readonly Operand[], words: ReadonlySet<string>) => {
    const scores = pool.map((o) => labelScore(o.label, words));
    const top = Math.max(0, ...scores);
    return top > 0 ? pool.filter((_, k) => scores[k] === top) : [];
  };
  const bound = bestLabelled(ops, subject);
  if (bound.length === 0) return false;
  const boundSentences = new Set(bound.map((o) => o.sentence));
  // Same-sentence companions, for a plain total or difference only.
  const companions = ops.filter((o) => boundSentences.has(o.sentence) && inClaimYear(o));

  const isPct = q.kind === "%";
  const target = isPct ? q.value : q.base;
  const cleanClause = clause.replace(BOUND_ROLE, " ");
  const claimDecline = LOSS_DIRECTION.test(cleanClause);
  const claimGrow =
    /\b(?:grew|growth|rose|increased?|up|gain(?:ed)?|higher)\b|增长|增加|上升|涨幅|增幅/i.test(cleanClause);
  const directional = claimGrow !== claimDecline;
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
    /\b(?:percentage\s+points?|pp|pts|basis\s+points?|bps|difference|spread|gap)\b|百分点|基点|差额|相差/i.test(cleanClause);

  /** Earlier → later: by bound years when both differ, else reading order (reversed under a descending header). */
  const chrono = (a: Operand, b: Operand): [Operand, Operand] => {
    if (a.year !== null && b.year !== null && a.year !== b.year) return a.year < b.year ? [a, b] : [b, a];
    const [first, second] = a.order <= b.order ? [a, b] : [b, a];
    return descendingHeader && a.year === null && b.year === null ? [second, first] : [first, second];
  };
  const val = (o: Operand) => (isPct ? o.q.value : o.q.base);
  const sameUnit = (a: Operand, b: Operand) =>
    a.q.kind === q.kind && b.q.kind === q.kind && a.q.dimension === b.q.dimension && dimsCompatible(q.dimension, a.q.dimension);

  const pairs = function* (list: readonly Operand[]) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        if (list[i]!.order !== list[j]!.order) yield [list[i]!, list[j]!] as const;
      }
    }
  };

  // 1. Plain total / non-directional difference (subject's sentences).
  if (allowSum || (allowDiff && !directional && (!isPct || allowPctPointDiff))) {
    for (const [a, b] of pairs(companions)) {
      if (!sameUnit(a, b)) continue;
      if (allowSum && matchesTarget(val(a) + val(b))) return true;
      if (allowDiff && !directional && (!isPct || allowPctPointDiff) && (matchesTarget(val(a) - val(b)) || matchesTarget(val(b) - val(a)))) {
        return true;
      }
    }
    if (allowSum) {
      const same = companions.filter((c) => c.q.kind === q.kind && dimsCompatible(q.dimension, c.q.dimension) && val(c) > 0);
      if (same.length >= 3 && same.length <= 12) {
        for (let i = 0; i < same.length; i += 1) {
          for (let j = i + 1; j < same.length; j += 1) {
            for (let k = j + 1; k < same.length; k += 1) {
              const [a, b, c] = [same[i]!, same[j]!, same[k]!];
              if (a.q.dimension !== b.q.dimension || b.q.dimension !== c.q.dimension) continue;
              if (matchesTarget(val(a) + val(b) + val(c))) return true;
            }
          }
        }
      }
    }
  }

  // 2. Average: the mean of every figure of the subject, in one unit.
  if (allowAvg) {
    const dims = new Set(bound.map((o) => o.q.dimension));
    for (const d of dims) {
      const members = bound.filter((o) => inClaimYear(o) && o.q.kind === q.kind && o.q.dimension === d && dimsCompatible(q.dimension, d));
      if (members.length >= 2 && matchesTarget(members.reduce((s, o) => s + val(o), 0) / members.length)) return true;
    }
  }

  // 3. Directional change between two figures of the subject.
  for (const [x, y] of pairs(bound)) {
    const [baseOp, currOp] = chrono(x, y);
    if (!inClaimYear(currOp)) continue;
    if (sameUnit(x, y)) {
      if (allowDiff && directional && (!isPct || allowPctPointDiff) && matchesDirectionalDelta(val(currOp) - val(baseOp))) {
        return true;
      }
      if (isPct && allowPctChange && !allowPctPointDiff && val(baseOp) !== 0) {
        if (matchesDirectionalDelta(((val(currOp) - val(baseOp)) / Math.abs(val(baseOp))) * 100)) return true;
      }
    }
    // Percentage-point difference (`rose by 20 percentage points` on 10% → 30%).
    if (!isPct && q.dimension === null && allowPctPointDiff && x.q.kind === "%" && y.q.kind === "%") {
      if (directional) {
        if (matchesDirectionalDelta(currOp.q.value - baseOp.q.value)) return true;
      } else if (matchesTarget(x.q.value - y.q.value) || matchesTarget(y.q.value - x.q.value)) {
        return true;
      }
    }
    if (isPct && x.q.kind === "" && y.q.kind === "" && x.q.dimension === y.q.dimension) {
      if (allowPctChange && baseOp.q.base !== 0) {
        if (matchesDirectionalDelta(((currOp.q.base - baseOp.q.base) / Math.abs(baseOp.q.base)) * 100)) return true;
      }
      if (allowPctRatio && !allowPctPartWhole && baseOp.q.base !== 0) {
        if (matchesTarget((currOp.q.base / baseOp.q.base) * 100)) return true;
      }
    }
    // 4. Scaling / multiple between two figures of the subject.
    if (!isPct && x.q.kind === "" && y.q.kind === "") {
      if (allowQuotient && q.dimension === null && x.q.dimension === y.q.dimension) {
        if (y.q.base !== 0 && matchesTarget(x.q.base / y.q.base)) return true;
        if (x.q.base !== 0 && matchesTarget(y.q.base / x.q.base)) return true;
      }
      if (allowScale && ((x.q.dimension === null && dimsCompatible(q.dimension, y.q.dimension)) || (y.q.dimension === null && dimsCompatible(q.dimension, x.q.dimension)))) {
        if (matchesTarget(x.q.base * y.q.base)) return true;
      }
    }
    if (!isPct && allowScale) {
      const [pct, amt] = x.q.kind === "%" && y.q.kind === "" ? [x, y] : y.q.kind === "%" && x.q.kind === "" ? [y, x] : [null, null];
      if (pct && amt && dimsCompatible(q.dimension, amt.q.dimension) && matchesTarget((pct.q.value / 100) * amt.q.base)) return true;
    }
  }

  // 5. Part of a whole: margin / share / proportion.
  if (isPct && allowPctPartWhole) {
    const ofNoun = /\b(?:of|in)\s+(?:the\s+|total\s+|group\s+)?([A-Za-z][\w&'’-]*(?:\s+[A-Za-z][\w&'’-]*)?)/i.exec(
      clause.slice(clause.search(PCT_PART_WHOLE_CUE_RE)),
    );
    const wholeWords = new Set(WHOLE_WORDS);
    if (ofNoun) for (const w of subjectWords(ofNoun[1]!)) wholeWords.add(w);
    if (/\btotal\b/i.test(clause)) wholeWords.add("total");
    const partSubject = new Set([...subject].filter((w) => !wholeWords.has(w) && !PART_WHOLE_CUE_WORDS.has(w)));
    if (partSubject.size === 0 && /\bmargin\b|利润率|净利率|毛利率/i.test(clause)) partSubject.add("profit");
    const yearOps = ops.filter((o) => o.q.kind === "" && inClaimYear(o));
    const parts = bestLabelled(yearOps, partSubject);
    {
      const wholes = yearOps.filter((o) => overlapCount(o.label, wholeWords) > 0);
      for (const part of parts) {
        for (const whole of wholes) {
          if (whole.order === part.order || whole.q.dimension !== part.q.dimension) continue;
          if (whole.q.base === 0 || Math.abs(part.q.base) > Math.abs(whole.q.base)) continue;
          if (matchesTarget((part.q.base / whole.q.base) * 100)) return true;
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

/**
 * Which way a clause says a figure went (v47). English and Chinese word lists;
 * "up"/"down" only before an amount ("up 10%", "down by $2 million"), so "up
 * to 10%" and "down payment" say nothing. 负增长 / "negative growth" is down.
 */
const UP_WORD_RE =
  /\b(?:r[io]se[sn]?|rising|increas(?:e|ed|es|ing)|gr[eo]w(?:s|n|ing|th)?|gained|improv(?:e|ed|es|ing|ement)|up(?=\s+(?:(?:by|from|about|approximately|nearly|almost|roughly|some|over)\s+)?[-+$€£¥￥(]?\d))\b|增长|上升|提高|增加|上涨|攀升|增幅/gi;
const DOWN_WORD_RE =
  /\b(?:fell|fall(?:s|en|ing)?(?!\s+(?:within|under|into|outside|on|due|short|back|below\s+the\s+threshold))|declin(?:e|ed|es|ing)|decreas(?:e|ed|es|ing)|dropp(?:ed|ing)|drops?|shr(?:a|i|u)nk(?:s|ing)?|reduc(?:e|ed|es|ing|tion)|down(?=\s+(?:(?:by|from|about|approximately|nearly|almost|roughly|some|over)\s+)?[-+$€£¥￥(]?\d))\b|下降|减少|下滑|降低|下跌|回落|降幅|缩减|萎缩/gi;
const NEGATIVE_GROWTH_RE = /负增长|\bnegative\s+growth\b/gi;
/** A denial or a hedge in the clause leaves its direction unread: "did not increase", 未增长, "increase or decrease". */
const DIRECTION_DENIED_RE = /\b(?:not|no|never|neither|nor|without|didn't|doesn't|wasn't|isn't|weren't|aren't|cannot|unchanged|flat)\b|未|没有|并非|不|无/i;
/** "improved" is up for income and down for a loss or a cost, so it is not read where those are named. */
const LOWER_IS_BETTER_RE = /\b(?:loss(?:es)?|deficit|costs?|expenses?|debt|churn|ratio|days?)\b|亏损|成本|费用|负债/i;
const EVALUATIVE_RE = /\bimprov/i;

type Direction = "up" | "down";

/**
 * The part of a clause that speaks of one figure (Codex on #254): in "Revenue
 * was $10 million and costs fell 5%", "fell" is the costs', not the revenue's.
 * Cut at a conjunction that starts another statement, around the figure's own
 * place in the clause (two equal figures in one clause each get their own part).
 */
const STATEMENT_JOIN_RE = /\b(?:and|but|while|whilst|whereas|although|though)\b|而|但|同时|并且|，|、/gi;
function segmentOf(clause: string, at: number, len: number): string {
  if (at < 0 || at + len > clause.length) return clause;
  let from = 0;
  let to = clause.length;
  for (const m of clause.matchAll(STATEMENT_JOIN_RE)) {
    const i = m.index!;
    if (i + m[0].length <= at) from = i + m[0].length;
    else if (i >= at + len) {
      to = i;
      break;
    }
  }
  return clause.slice(from, to);
}

/** The statement about the figure at `start..end` of `text`. */
function statementFinder(text: string): (start: number, end: number) => string {
  const clauseAt = clauseFinder(text);
  return (start, end) => {
    const clause = clauseAt(start, end);
    const from = text.lastIndexOf(clause, start);
    return from < 0 ? clause : segmentOf(clause, start - from, end - start);
  };
}

function clauseDirection(clause: string, q: Quantity, figureText: string): { dir: Direction; word: string } | null {
  if (DIRECTION_DENIED_RE.test(clause)) return null;
  const neg = [...clause.matchAll(NEGATIVE_GROWTH_RE)].map((m) => m[0]);
  const rest = clause.replace(NEGATIVE_GROWTH_RE, " ");
  const up = [...rest.matchAll(UP_WORD_RE)].map((m) => m[0]);
  const down = [...neg, ...[...rest.matchAll(DOWN_WORD_RE)].map((m) => m[0])];
  // "+12%" in a table is a change; "+10°C" is a reading above zero (Codex on #254).
  if (signedPositive(figureText) && q.value > 0 && (q.kind === "%" || q.points)) up.push("+");
  if (up.length > 0 && down.length > 0) return null;
  if (up.length > 0) {
    if (up.every((w) => EVALUATIVE_RE.test(w)) && LOWER_IS_BETTER_RE.test(clause)) return null;
    return { dir: "up", word: up[0]! };
  }
  if (down.length > 0) return { dir: "down", word: down[0]! };
  return null;
}

/**
 * A figure the claim and the passage share, said to have gone opposite ways
 * (v47): "Revenue increased by 10%" over "Revenue decreased by 10%", 收入增长10%
 * over 收入下降10%, a table cell `+12%` over "revenue fell 12%". The figure is
 * found, so the number check passes it; only the words beside it differ. Held
 * only when the claim's clause reads one way and every place the passage
 * states the figure reads the other.
 */
export function directionMismatch(claim: string, context: string): string[] {
  const claimText = prepareText(claim);
  const claimClause = statementFinder(claimText);
  const ctxText = prepareText(context);
  const ctxClause = statementFinder(ctxText);
  const ctx = quantities(context, { implicit: true }).filter((c) => c.start !== undefined && c.end !== undefined);
  const reasons: string[] = [];
  for (const q of quantities(claim)) {
    if (q.start === undefined || q.end === undefined || q.value <= 0 || bareYear(q)) continue;
    if (q.dimension === "date" || q.dimension === "clock" || q.dimension === "quarter") continue;
    const mine = clauseDirection(claimClause(q.start, q.end), q, q.text);
    if (!mine) continue;
    const matches = ctx.filter((c) => c.value > 0 && statedIn(q, [c]));
    if (matches.length === 0) continue;
    const theirs = matches.map((c) => clauseDirection(ctxClause(c.start!, c.end!), c, c.text));
    if (theirs.every((t) => t !== null && t.dir !== mine.dir)) reasons.push(`${q.text} (${theirs[0]!.word}, not ${mine.word})`);
  }
  return reasons;
}
