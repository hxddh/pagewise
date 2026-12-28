/**
 * A mark's words on a page OCR read, where it misread a letter or two of them (56.0).
 *
 * One wrong character in a long passage lost the mark on it. The passage is taken for the same one when the document
 * has nothing else like it, and each letter that differs can only be a misreading: one of its shape, in the middle of
 * a long word, and the word it makes is nowhere else in the document. In a number, a negation, a short word, or one of
 * the characters a Chinese clause turns on, a letter may be the whole difference between two clauses: then the mark
 * stays lost.
 */
import { foldWords, quoteWeight } from "../lib/quote-locate";

/** Folded, some eight words, or twenty characters: less is not surely the same passage. */
const MIN_WEIGHT = 40;
/** And no more than this, as every place like it is compared letter by letter. */
const MAX_CHARS = 1_200;
/** One misreading in this much. */
const WEIGHT_PER_SLIP = 40;
/** Another passage that differs by less than this is too like it. */
const UNLIKE = 0.2;
/** Letters in a word that may be misread: among shorter ones too many are a letter apart ("shall", "small"). */
const MIN_WORD = 6;
const MAX_CANDIDATES = 40;

const HAN = /\p{Script=Han}/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;

/** Two letters read as one, or the reverse. */
const LOOK_ALIKE = new Set(["rn m", "m rn", "cl d", "d cl", "vv w", "w vv", "li h", "h li", "ii u", "u ii"]);
/** Letters taken for each other: any two of a group. Another letter was put there, and makes another word. */
const SHAPES = ["ceo", "aeos", "nuh", "nrm", "hbk", "iljt", "tfr", "gqy", "pq", "uvwy", "szx", "dl"];
const alike = (a: string, b: string) => LOOK_ALIKE.has(`${a} ${b}`) || (a.length === 1 && b.length === 1 && (!LETTER.test(b) || SHAPES.some((s) => s.includes(a) && s.includes(b))));
/** Words of six letters and more that change what a clause says or how much of it there is. */
const DECISIVE_WORDS =
  /^(?:cannot|without|unless|except|neither|either|should|before|within|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|eighty|ninety|seventy|hundred|thousand|million|billion|second|fourth|seventh|eighth|monthly|weekly|annual|annually|yearly|quarterly|maximum|minimum|january|february|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/;
/** Small words that are always there: made into what is no small word, one of them was misread, as "tne" and "ot" are. */
const PLAIN = new Set("the this that these those to of on at in is it its as be by for from with you your we our their them they which such are".split(" "));
const SMALL = new Set(
  [...PLAIN, ..."a an and any all am or nor not no non if so do go he she his her him my me us i who whom whose what when then than there here one two ten six nine five four off out up upon into onto per via was were has had have but yet each both some few may can will must shall own".split(" ")],
);
const DECISIVE_CHARS =
  /[甲乙丙丁戊买卖购售供需收付出租承发借贷委受托抵质押担保转让赠继不未无非没勿免否莫可应须得必能会宜准许禁止前后内外上下左右早晚先终始起至到从逾超满足大小多少高低长短增减加升降正负盈亏全部分仅只每各任均且或和及与并但除是有零一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟半倍首末次第元角日月年天周季时东西南北男女父母夫妻子公私单双原被新旧同异真假死生权责利息本税]/;

interface Slip {
  /** Where in the mark's words, and what stands there and on the page. */
  at: number;
  was: string;
  is: string;
  /** Where on the page, from the start of the passage. */
  on: number;
}

/** How `text`, from anywhere near its start to anywhere near its end, differs from `needle` at the least. */
function compare(needle: string, text: string): { from: number; to: number; distance: number; slips: Slip[] } {
  const [n, m] = [needle.length, text.length];
  const w = m + 1;
  const cost = new Uint16Array((n + 1) * w);
  for (let i = 1; i <= n; i += 1) {
    cost[i * w] = i;
    for (let j = 1; j <= m; j += 1) {
      const same = needle[i - 1] === text[j - 1] ? 0 : 1;
      cost[i * w + j] = Math.min(cost[(i - 1) * w + j - 1]! + same, cost[(i - 1) * w + j]! + 1, cost[i * w + j - 1]! + 1);
    }
  }
  let to = 0;
  for (let j = 1; j <= m; j += 1) if (cost[n * w + j]! < cost[n * w + to]!) to = j;
  const slips: Slip[] = [];
  let [i, j] = [n, to];
  while (i > 0) {
    const here = cost[i * w + j]!;
    const same = j > 0 && needle[i - 1] === text[j - 1];
    if (same && here === cost[(i - 1) * w + j - 1]) {
      i -= 1;
      j -= 1;
      continue;
    }
    const [end, on] = [i, j];
    if (j > 0 && here === cost[(i - 1) * w + j - 1]! + 1) [i, j] = [i - 1, j - 1];
    else if (here === cost[(i - 1) * w + j]! + 1) i -= 1;
    else j -= 1;
    const last = slips[slips.length - 1];
    const [was, is] = [needle.slice(i, end), text.slice(j, on)];
    // Right before the one after it: one misreading, of two letters.
    if (last && last.at === end && last.on === on) Object.assign(last, { at: i, on: j, was: was + last.was, is: is + last.is });
    else slips.push({ at: i, was, is, on: j });
  }
  return { from: j, to, distance: cost[n * w + to]!, slips: slips.map((s) => ({ ...s, on: s.on - j })) };
}

/** Where passages like `needle` may start: as many of its pieces stand there as they do in it. */
function candidates(needle: string, text: string): number[] | null {
  const size = quoteWeight(needle) > needle.length * 1.5 ? 4 : 8;
  const starts: number[] = [];
  let pieces = 0;
  for (let i = 0; i + size <= needle.length; i += size) {
    const piece = needle.slice(i, i + size);
    const at: number[] = [];
    for (let k = text.indexOf(piece); k >= 0 && at.length <= 200; k = text.indexOf(piece, k + 1)) at.push(k - i);
    if (at.length > 200) continue;
    pieces += 1;
    starts.push(...at);
  }
  starts.sort((a, b) => a - b);
  const drift = Math.ceil(needle.length * 0.1) + 2;
  const out: number[] = [];
  for (let i = 0; i < starts.length; ) {
    let k = i;
    while (k < starts.length && starts[k]! - starts[i]! <= drift) k += 1;
    if (k - i >= Math.max(2, pieces * 0.3)) {
      out.push(starts[(i + k) >> 1]!);
      if (out.length > MAX_CANDIDATES) return null;
      i = k;
    } else i += 1;
  }
  return out;
}

/** The mark's words where they are in it folded, which has taken away what was between them; null when that cannot be told. */
function wordsOf(text: string, needle: string): Array<{ from: number; to: number }> | null {
  const out: Array<{ from: number; to: number }> = [];
  let at = 0;
  for (const [piece] of text.normalize("NFC").matchAll(/(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}])+|\p{Script=Han}+|[^\p{L}\p{N}\p{M}]+|[^]/gu)) {
    const to = at + foldWords(piece).length;
    if (LETTER.test(piece) && !HAN.test(piece)) out.push({ from: at, to });
    at = to;
  }
  return at === needle.length ? out : null;
}

/** Whether what the page has there can only be a misreading of the mark's letters. */
function misread({ at, was, is, on }: Slip, needle: string, words: ReadonlyArray<{ from: number; to: number }>, passage: string, text: string): boolean {
  // Nor at either end, where what follows may be more of another word.
  if (DIGIT.test(was + is) || at < 2 || at + was.length > needle.length - 2) return false;
  const elsewhere = (word: string) => text.indexOf(word) !== text.lastIndexOf(word);
  if (HAN.test(was) || HAN.test(is)) {
    if (was.length !== 1 || is.length !== 1 || !HAN.test(was) || DECISIVE_CHARS.test(was + is)) return false;
    // A letter or a sign in the middle of Chinese words.
    if (!HAN.test(is)) return HAN.test(passage[on - 1]!) && HAN.test(passage[on + 1]!);
    // With either neighbour a word the document has: that is what it says there.
    return !elsewhere(passage[on - 1]! + is) && !elsewhere(is + passage[on + 1]!);
  }
  if (!LETTER.test(was + is)) {
    // A full stop for a comma; in an amount it is another amount.
    return !DIGIT.test((needle[at - 1] ?? "") + (needle[at + was.length] ?? ""));
  }
  if (!alike(was, is)) return false;
  const word = words.find((w) => at >= w.from && at + was.length <= w.to);
  if (!word || word === words[0] || word === words[words.length - 1]) return false;
  const [old, now] = [needle.slice(word.from, word.to), passage.slice(on - (at - word.from), on + is.length + (word.to - at - was.length))];
  if (DIGIT.test(old + now) || DECISIVE_WORDS.test(old) || DECISIVE_WORDS.test(now)) return false;
  if (PLAIN.has(old)) return now.length === old.length && !SMALL.has(now);
  // Not its first letter or its last two: "lessor" and "lessee", "legal" and "illegal" are both words.
  return old.length >= MIN_WORD && at > word.from && at + was.length < word.to - 1 && !elsewhere(now);
}

/** The one passage of `text` (the document's words, folded) that is the mark's but for what OCR misread; null when in doubt. */
export function misreadPlace(markText: string, needle: string, text: string): { from: number; to: number } | null {
  const weight = quoteWeight(needle);
  if (weight < MIN_WEIGHT || needle.length > MAX_CHARS || foldWords(markText) !== needle) return null;
  const starts = candidates(needle, text);
  if (!starts || starts.length === 0) return null;
  const drift = Math.ceil(needle.length * 0.1) + 2;
  const found = starts
    .map((start) => {
      const at = Math.max(0, start - drift);
      const like = compare(needle, text.slice(at, start + needle.length + drift));
      return { ...like, from: at + like.from, to: at + like.to };
    })
    .sort((a, b) => a.distance - b.distance);
  const best = found[0]!;
  if (best.slips.length > Math.floor(weight / WEIGHT_PER_SLIP)) return null;
  if (found.some((f) => (f.to <= best.from || f.from >= best.to) && f.distance < needle.length * UNLIKE)) return null;
  const words = wordsOf(markText, needle);
  if (!words) return null;
  const passage = text.slice(best.from, best.to);
  const used = new Set<number>();
  for (const slip of best.slips) {
    const word = words.findIndex((w) => slip.at >= w.from && slip.at < w.to);
    // Two in one word make another word of it.
    if (!misread(slip, needle, words, passage, text) || (word >= 0 && used.has(word))) return null;
    used.add(word);
  }
  return best;
}
