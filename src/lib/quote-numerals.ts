import { chineseNumeral } from "./figures/read";

const DIGITS = "零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖";
const NUMERAL_RE = new RegExp(
  String.raw`(百分之)?(?:(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(万亿|[万亿])?|([${DIGITS}十拾][${DIGITS}十百千万亿拾佰仟]*)(?:点([零〇一二三四五六七八九]+))?)`,
  "g",
);
const RUN = new RegExp(`[${DIGITS}]{2}`);
const YEAR = new RegExp(`^[${DIGITS}]{4}$`);

/** A Chinese numeral that can be read one way only: not 三四 (three or four), nor 三百五 (350, and not 305). */
function plainNumeral(s: string): number | null {
  const alone = s.replace(/[零〇]/g, "");
  if (YEAR.test(s) || (/^[^十百千万亿拾佰仟]+$/.test(s) && alone.length < s.length)) return chineseNumeral(s);
  if (RUN.test(alone) || new RegExp(`[百千万亿佰仟][${DIGITS}]$`).test(s)) return null;
  return chineseNumeral(s);
}

/**
 * Folded words with their numbers in digits (56.0), so that 36个月 is found where the page writes 三十六个月.
 * `at[i]` is where character `i` of `text` begins in the words given, `end[i]` where it ends.
 * A number that touches another, or can be read two ways, stays as it is written: different numbers never meet.
 */
export function inDigits(words: string): { text: string; at: number[]; end: number[] } {
  let text = "";
  const at: number[] = [];
  const end: number[] = [];
  const copy = (from: number, to: number) => {
    for (let i = from; i < to; i += 1) {
      text += words[i];
      at.push(i);
      end.push(i + 1);
    }
  };
  let done = 0;
  let last = -1;
  for (const m of words.matchAll(NUMERAL_RE)) {
    const [whole, percent, digits, decimals, scale, chinese, point] = m;
    const [from, to] = [m.index, m.index + whole.length];
    const touches = last === from || /[\d.,]/.test(words[from - 1] ?? "") || /[\d点]/.test(words[to] ?? "");
    last = to;
    if (touches) continue;
    let value: string | null;
    if (digits) {
      const plain = digits.replace(/,/g, "") + (decimals ?? "");
      value = scale ? String(Number((Number(plain) * (scale === "万" ? 1e4 : scale === "亿" ? 1e8 : 1e12)).toPrecision(15))) : plain;
    } else {
      const n = plainNumeral(chinese!);
      value = n === null ? null : `${n}${point ? `.${[...point].map((c) => chineseNumeral(c)).join("")}` : ""}`;
    }
    if (value === null) continue;
    copy(done, from);
    for (const c of percent ? `${value}%` : value) {
      text += c;
      at.push(from);
      end.push(to);
    }
    done = to;
  }
  copy(done, words.length);
  return { text, at, end };
}

/** Where `needle` is in `page`, both by `inDigits`, no number of either cut in two: 6个月 is not the end of 36个月. */
export function findInDigits(page: string, needle: string, from: number): number {
  for (let i = page.indexOf(needle, from); i >= 0; i = page.indexOf(needle, i + 1)) {
    const [before, after] = [page[i - 1] ?? "", page.slice(i + needle.length, i + needle.length + 2)];
    if (/\d/.test(needle[0]!) && /[\d.,点]/.test(before)) continue;
    if (/\d$/.test(needle) && /^(?:\d|[.,]\d|[点%‰])/.test(after)) continue;
    return i;
  }
  return -1;
}
