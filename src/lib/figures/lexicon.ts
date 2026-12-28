/**
 * The words the figure check knows, as data (v48): units, currencies, scales,
 * and the words for a change, a profit and a loss. A new word goes in one row
 * here; every pattern the reader and the comparison use is built from these.
 */

export type QuantityKind = "" | "%" | "‰" | "‱";
type Currency = "yuan" | "usd" | "eur" | "gbp" | "hkd" | "jpy" | "chf" | "cad" | "aud" | "sgd" | "krw" | "inr";
export type Dimension =
  | "month" | "day" | "workday" | "hour" | "minute" | "time" | "date" | Currency
  | "data" | "energy" | "pressure" | "mass" | "length" | "volume" | "power" | "freq" | "area" | "temp"
  /** A time of day, valued in hours (`10:30 a.m.` → 10.5). */
  | "clock"
  /** A calendar quarter by its ordinal (`Q3`, "third quarter", 第三季度). */
  | "quarter"
  | null;
export type RatePeriod = "second" | "minute" | "hour" | "day" | "week" | "month" | "quarter" | "year";

/** Each currency: its signs and codes, its names in English, its names in Chinese. Qualified dollars come before the plain one. */
const CURRENCIES: Array<[Currency, string[], string, string]> = [
  ["cad", ["CAD", "CA$", "C$"], "canadian\\s+dollars?", "加拿大元|加元|加币"],
  ["aud", ["AUD", "AU$", "A$"], "australian\\s+dollars?", "澳大利亚元|澳元|澳币"],
  ["sgd", ["SGD", "S$"], "singapore\\s+dollars?", "新加坡元|新元"],
  ["hkd", ["HKD", "HK$"], "hong\\s+kong\\s+dollars?", "港元|港币"],
  ["usd", ["USD", "US$", "$"], "(?:US\\s+|U\\.S\\.\\s+|american\\s+)?dollars?", "美元|美金"],
  ["eur", ["EUR", "€"], "euros?", "欧元"],
  ["gbp", ["GBP", "£"], "pounds?(?:\\s+sterling)?|sterling", "英镑"],
  ["jpy", ["JPY"], "yen", "日元|日圆"],
  ["chf", ["CHF"], "(?:swiss\\s+)?francs?", "瑞士法郎"],
  // "won" only as money: not "2019 won the award".
  ["krw", ["KRW", "₩"], "(?:korean\\s+)?won(?!\\s+(?:the|a|an|by|over|against|in|at|on|its|their|his|her|our|first|second|third)\\b)", "韩元"],
  ["inr", ["INR", "₹"], "rupees?", "卢比"],
  ["yuan", ["RMB", "CNY", "人民币", "¥", "￥"], "(?:chinese\\s+)?yuan|renminbi", "元|人民币"],
];
export const CURRENCY_DIMS: ReadonlySet<Dimension> = new Set(CURRENCIES.map(([d]) => d));

const esc = (s: string) => s.replace(/[$.]/g, "\\$&");
const signs = CURRENCIES.flatMap(([, s]) => s).sort((a, b) => b.length - a.length);
/** Every sign or code that can stand before an amount, as a pattern. */
export const CURRENCY_SIGN = signs.map(esc).join("|");
const BY_SIGN = new Map(CURRENCIES.flatMap(([d, s]) => s.map((x) => [x, d] as const)));
export const currencyOfSign = (raw: string | undefined): Dimension => (raw ? (BY_SIGN.get(raw.trim().toUpperCase()) ?? null) : null);

const codeWord = (s: string[]) => s.filter((x) => /^[A-Z]{3}$/.test(x)).join("|");
export const CURRENCY_WORD_AFTER_RE = new RegExp(`^\\s*(?:${CURRENCIES.map(([, s, en]) => `${codeWord(s)}|${en}`).join("|")})\\b`, "i");

/** Dollars this file has no dimension for, and other money: named, so never taken for one it knows. */
const OTHER_DOLLARS =
  "new\\s+zealand|taiwan(?:ese)?|NT|jamaican|bahamian|fijian|zimbabwe(?:an)?|namibian|liberian|guyanese|barbados|belize|brunei|tobago|caribbean";
const OTHER_MONEY_RE = new RegExp(
  `\\b(?:(?:${OTHER_DOLLARS})\\s+dollars?|pesos?|rubles?|roubles?|lira|lire|kronor|krona|kroner|krone|rand|baht|ringgit|rupiah|dirhams?|riyals?|rials?|shekels?|zlotys?|forints?|hryvnias?|naira|lei)\\b|新台币|纽元|卢布|比索|里拉|克朗|兰特|泰铢|林吉特`,
  "i",
);
/** The currencies `text` names in words or signs. */
export function currenciesNamed(text: string): Set<Dimension | "other"> {
  const out = new Set<Dimension | "other">();
  if (OTHER_MONEY_RE.test(text)) out.add("other");
  let rest = text.replace(new RegExp(OTHER_MONEY_RE.source, "gi"), " ");
  for (const [dim, sign, en, zh] of CURRENCIES) {
    const re = new RegExp(`(?<![A-Za-z])(?:${sign.map(esc).join("|")})(?![A-Za-z])|\\b(?:${en})\\b|${zh}`, "gi");
    const without = rest.replace(re, " ");
    if (without !== rest) out.add(dim);
    rest = without;
  }
  return out;
}

/** Units: dimension, size in the dimension's base unit, English, Chinese. Months and years are not days; a business day is neither. */
const UNIT_ROWS: Array<[Dimension, number, string, string]> = [
  ["workday", 1, "(?:consecutive\\s+)?(?:business|working)\\s+days?", "个?工作日"],
  ["month", 1, "(?:consecutive\\s+|calendar\\s+)?months?", "个月"],
  ["month", 12, "years?|yrs?", "年"],
  ["month", 3, "quarters?", "个?季度"],
  ["time", 7 * 86_400, "weeks?", "周|星期"],
  ["time", 86_400, "(?:consecutive\\s+|calendar\\s+)*days?", "个?连续日|自然日|日历日|日|天"],
  ["time", 3_600, "hours?|hrs?", "个?小时"],
  ["time", 60, "minutes?|mins?", "分钟"],
  ["time", 1e-9, "nanoseconds?|ns", "纳秒"],
  // NFKC writes the micro sign as a Greek mu.
  ["time", 1e-6, "microseconds?|[µμ]s", "微秒"],
  ["time", 0.001, "milliseconds?|ms", "毫秒"],
  ["time", 1, "seconds?|secs?|s", "秒钟?"],
  ["data", 1024 ** 4, "TiB", ""], ["data", 1024 ** 3, "GiB", ""], ["data", 1024 ** 2, "MiB", ""], ["data", 1024, "KiB", ""],
  ["data", 1e15, "PB|petabytes?", ""], ["data", 1e12, "TB|terabytes?", ""], ["data", 1e9, "GB|gigabytes?", ""],
  ["data", 1e6, "MB|megabytes?", ""], ["data", 1e3, "KB|kilobytes?", ""], ["data", 1, "bytes?", "字节"],
  // Grams, square metres, metres, millilitres, watts, hertz.
  ["mass", 1e6, "metric\\s+tons?|tonnes?|t(?=\\/)", "吨"], ["mass", 1e3, "kilograms?|kg", "公斤|千克"], ["mass", 1e-3, "milligrams?|mg", "毫克"],
  ["mass", 1e-6, "micrograms?|[µμ]g|ug", "微克"], ["mass", 1, "grams?|(?-i:g)", "克"],
  ["area", 1e6, "sq\\.?\\s*km|km²|km2", "平方公里|平方千米"], ["area", 1e4, "hectares?", "公顷"],
  ["area", 1, "sq\\.?\\s*m|m²|m2", "平方米|平米"], ["area", 0.09290304, "sq\\.?\\s*ft|square\\s+feet", "平方英尺"],
  ["length", 1e3, "kilomet(?:er|re)s?|km", "公里|千米"], ["length", 0.01, "centimet(?:er|re)s?|cm", "厘米"],
  ["length", 1e-3, "millimet(?:er|re)s?|mm", "毫米"], ["length", 1e-6, "micromet(?:er|re)s?|[µμ]m|um", "微米"],
  ["length", 1e-9, "nanomet(?:er|re)s?|nm", "纳米"], ["length", 1, "met(?:er|re)s?", "米"],
  ["volume", 1, "millilit(?:er|re)s?|ml", "毫升"], ["volume", 1e3, "lit(?:er|re)s?", "升"],
  ["pressure", 1e6, "MPa|megapascals?", "兆帕"], ["pressure", 1e5, "bars?", "巴"], ["pressure", 1e3, "kPa|kilopascals?", "千帕"], ["pressure", 6894.757, "psi", ""],
  ["energy", 1e9, "TWh|terawatt[\\s-]?hours?", "太瓦时"], ["energy", 1e6, "GWh|gigawatt[\\s-]?hours?", "吉瓦时"], ["energy", 1e3, "MWh|megawatt[\\s-]?hours?", "兆瓦时"],
  ["energy", 1, "kWh|kilowatt[\\s-]?hours?", "千瓦时"], ["power", 1e9, "gigawatts?|GW", "吉瓦"], ["power", 1e6, "megawatts?|MW", "兆瓦"], ["power", 1e3, "kilowatts?|kW", "千瓦"], ["power", 1, "watts?", "瓦特?"],
  ["freq", 1e9, "gigahertz|GHz", "千兆赫"], ["freq", 1e6, "megahertz|MHz", "兆赫"], ["freq", 1e3, "kilohertz|kHz", "千赫"], ["freq", 1, "hertz|Hz", "赫兹"],
  ["temp", 1, "°\\s?C|℃|degrees?\\s+(?:celsius|centigrade)", "摄氏度"],
  ["usd", 0.01, "cents?", ""],
];
/** `(?-i:g)` is spelled out for engines without inline flags: a gram is never `G`. */
const unitRe = (en: string, zh: string) => {
  const gram = en.includes("(?-i:g)");
  const words = en.replace("|(?-i:g)", "");
  const parts = [words && `(?:${words})(?![A-Za-z0-9²])`, zh].filter(Boolean).join("|");
  const re = new RegExp(`^(?:${parts})`, "i");
  return gram ? { test: (s: string) => re.test(s) || /^g(?![A-Za-z0-9])/.test(s) } : re;
};
const CN_MULTIPLES: Array<[string, number]> = [["万亿", 1e12], ["亿", 1e8], ["千万", 1e7], ["百万", 1e6], ["万", 1e4], ["千", 1e3], ["", 1]];
const UNITS: Array<[{ test(s: string): boolean }, Dimension, number]> = [
  ...UNIT_ROWS.map(([dim, size, en, zh]) => [unitRe(en, zh), dim, size] as [{ test(s: string): boolean }, Dimension, number]),
  ...CURRENCIES.flatMap(([dim, sign, en, zh]) => [
    [new RegExp(`^(?:(?:${[codeWord(sign), en].filter(Boolean).join("|")})\\b|${sign.map(esc).join("|")})`, "i"), dim, 1] as [RegExp, Dimension, number],
    ...CN_MULTIPLES.map(([m, x]) => [new RegExp(`^${m}(?:${zh})`), dim, x] as [RegExp, Dimension, number]),
  ]),
];
/** The unit written right after a figure, and its size. */
export function unitAfter(rest: string): [Dimension, number] {
  const r = rest.replace(/^\s+/, "");
  for (const [re, dim, size] of UNITS) if (re.test(r)) return [dim, size];
  return [null, 1];
}

const zhUnits = [...UNIT_ROWS.map((r) => r[3]), ...CURRENCIES.map((c) => `(?:万亿|[千百]?万|亿)?(?:${c[3]})`)].filter(Boolean).join("|");
/** What must follow a Chinese numeral for it to be a figure and not a word (统一). */
export const CN_FOLLOW_RE = new RegExp(`^(?:${zhUnits}|学时|个?基点|个?百分点|份|次|期|倍|名|台|套|项|人|页|条|款|%)`);
const enUnits = [...UNIT_ROWS.map((r) => r[2].replace("|(?-i:g)", "")).filter(Boolean), ...CURRENCIES.map((c) => [codeWord(c[1]), c[2]].filter(Boolean).join("|"))].join("|");
/** The same for an English number word ("fifteen business days", not "one party"). */
export const EN_FOLLOW_RE = new RegExp(
  `^\\s*(?:\\(\\s*\\d+\\s*\\)\\s*)?(?:(?:${enUnits}|percent(?:age\\s+points?)?|per\\s+cent|basis\\s+points?|bps?|million|billion|thousand|crores?|lakhs?)\\b)`,
  "i",
);

export const FAHRENHEIT_AFTER_RE = /^\s*(?:°\s?F\b|℉|华氏度?|degrees?\s+fahrenheit\b)/i;
export const BASIS_POINTS_AFTER_RE = /^\s*(?:bps?\b|basis\s+points?\b|个?基点)/i;
export const PERCENT_POINTS_AFTER_RE = /^\s*(?:percentage[\s-]+points?\b|(?:pp|pts|ppts)\b|(?:points?)\b(?!\s+(?:out|of)\b)|个?百分点)/i;

/** Nouns of counted things after a bare figure: `5 kg` is not "5000 units". */
export const COUNT_NOUN_RE =
  /^[^\S\n]*(?:units?|items?|pieces?|pcs\b|employees?|staff|people|persons?|workers?|customers?|clients?|users?|members?|shares?|copies|sites?|stores?|locations?|offices?|branches|vehicles?|devices?|licen[cs]es?|seats?|beds?|patients?|students?|accounts?|orders?|transactions?|cases?|claims?|households?|countries|cities|projects?|products?|SKUs?|人|名|位|个(?!月|工作日|小时|季度)|件|台|套|份|家|辆|张|户|座|间|只|头|部)/i;

const PERIOD_OF: Record<string, RatePeriod> = {
  second: "second", minute: "minute", hour: "hour", 秒: "second", 分钟: "minute", 小时: "hour",
  day: "day", daily: "day", 日: "day", 天: "day",
  week: "week", weekly: "week", 周: "week",
  month: "month", monthly: "month", mo: "month", 月: "month",
  quarter: "quarter", quarterly: "quarter", 季: "quarter", 季度: "quarter",
  year: "year", yearly: "year", annum: "year", annual: "year", annually: "year", annualized: "year", annualised: "year", yr: "year", 年: "year",
};
const PER_AFTER_RE =
  /^\s*(?:(?:[a-z]+\s+){0,4}?per\s+(second|minute|hour|day|week|month|quarter|year|annum)\b|(?:a|an|each|every)\s+(second|minute|hour|day|week|month|quarter|year|annum)\b|\/\s*(day|week|month|mo|quarter|year|yr)\b|(p\.\s?a\.?)(?!\w)|(daily|weekly|monthly|quarterly|annually|yearly)\b(?!\s+[a-z])|(?:[万亿]?元|美元|欧元|港元)?\s*\/\s*(天|日|周|月|季度?|年)|每(天|日|周|月|季度?|年))/i;
const PER_BEFORE_RE =
  /(?:\b(daily|weekly|monthly|quarterly|annual|annuali[sz]ed|yearly)\s+(?:[a-z]+\s+){0,2}(?:of|is|was|at|=)?\s*|每(天|日|周|月|季度?|年)\s*(?:为|是|按|支付|收取)?\s*|(日|月|年)(?:利率|息|费率|租金|租)\s*(?:为|是|按|不(?:超过|高于|低于|少于)|最[高低]|至[多少])?\s*)$/i;

/** The period a figure is per, and how much of what follows it says so: `1.5% per month`, `$500 a year`, `年利率 5%`. */
export function periodAround(before: string, after: string): { per?: RatePeriod; len: number } {
  const a = PER_AFTER_RE.exec(after);
  const word = a ? (a[4] ? "annum" : a.slice(1).find(Boolean)!) : (PER_BEFORE_RE.exec(before)?.slice(1).find(Boolean) ?? "");
  const per = PERIOD_OF[word.toLowerCase()];
  return per ? { per, len: a ? a[0].length : 0 } : { len: 0 };
}

export const EN_SCALE: Record<string, number> = {
  thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12,
  crore: 1e7, crores: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5,
};
export const SHORT_SCALE: Record<string, number> = { bn: 1e9, mn: 1e6, mm: 1e6, tn: 1e12, k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

/** An approximation beside a figure: "rose about 2%", 约 2%, "$1.3 billion or so". */
export const APPROX =
  "(?:about|approximately|approx\\.?|around|roughly|nearly|almost|some|over|under|just|an\\s+estimated|estimated|a\\s+further|further|another|了|约为?|大约|近|超过|逾)";
export const HEDGE_RE = /\b(?:about|approximately|approx|around|roughly|nearly|almost|some|circa|close\s+to|or\s+so)\b|约|大约|近|左右|上下|将近/i;

/** Words that say a figure went up, or down. "up" and "down" only before an amount; "improved" says neither. */
export const UP_WORDS =
  "r[io]se[sn]?|rising|raise[sd]?|raising|boost(?:s|ed)?|increas(?:e|ed|es|ing)|(?<!negative\\s)gr[eo]w(?:s|n|ing|th)?|gain(?:ed|s)?|climb(?:s|ed)?|jump(?:s|ed)?|surg(?:e|es|ed)|widen(?:s|ed|ing)?|accelerat(?:e|ed|es|ing)|(?:net\\s+)?inflows?|expand(?:s|ed)?|expansion|lift(?:ed|s)?|hik(?:e|es|ed)|warm(?:ed|s|ing)|warmer|lengthen(?:ed|s)?|higher(?=\\s+by)|up(?=\\s+(?:(?:by|from|about|approximately|nearly|almost|roughly|some|over)\\s+)?[-+$€£¥￥(]?\\d)";
export const DOWN_WORDS =
  "negative\\s+growth|(?:net\\s+)?outflows?|fell|fall(?:s|en|ing)?(?!\\s+(?:within|under|into|outside|on|due|short|back|below\\s+the\\s+threshold))|declin(?:e|ed|es|ing)|decreas(?:e|ed|es|ing)|dropp(?:ed|ing)|drops?|shr(?:a|i|u)nk(?:s|ing)?|reduc(?:e|ed|es|ing|tion|tions)|cuts?|lower(?:s|ed|ing)|(?<=\\b(?:to|will|would|and)\\s)lower(?=\\s+(?:the|its|their|interest|policy|rates?))|narrow(?:s|ed|ing)?|contract(?:ed|ion)|slump(?:ed)?|plung(?:e|ed)|tumbled?|eas(?:ed|ing)|dips?|dipped|slid|slides?|cool(?:ed|s|ing)|cooler|shorten(?:ed|s)?|lower(?=\\s+by)|down(?=\\s+(?:(?:by|from|about|approximately|nearly|almost|roughly|some|over)\\s+)?[-+$€£¥￥(]?\\d)";
export const UP_ZH = "(?<!负)增长|(?<!净)增加|增至|增到|增幅|上升|升至|升到|升高|提高|提升|上涨|涨幅|升幅|攀升|上调|扩大|加息|调高|延长|净增|流入";
export const DOWN_ZH = "负增长|下降|降至|降到|降低|降幅|减少|减至|下滑|下跌|跌幅|跌至|回落|缩减|萎缩|收窄|下调|降息|调低|缩短|净减|流出|稀释";
/** Change words with no direction of their own. */
export const NEUTRAL_CHANGE = "improv(?:e|ed|es|ing|ements?)|deteriorat(?:ed|ion)|chang(?:e|ed|es)|moved?|swings?|shift(?:s|ed)?|变动|改善";

export const PROFIT_WORDS = "net\\s+(?:income|profit|earnings)|(?:operating\\s+)?profits?|(?:operating\\s+)?income|earnings|净利润|净收益|利润|盈利";
export const LOSS_WORDS = "loss(?:es)?|lost|deficit|净亏损|亏损|净亏";
export const LOSS_RE = new RegExp(`\\b(?:loss(?:es)?|lost|deficit|shortfall|negative|minus)\\b|亏|零下|负(?=\\s*\\d|数|值)`, "i");
/** A denial leaves a statement's direction and sign unread: "did not increase", 未增长. */
export const DENIED_RE =
  /\b(?:not|no|never|neither|nor|without|didn't|doesn't|wasn't|isn't|weren't|aren't|cannot|unchanged|flat)\b|未|没有|并非|不(?!良|动产|同|锈|含|变价|少于|低于|超过|高于|足)|无(?!形|线|人)/i;
