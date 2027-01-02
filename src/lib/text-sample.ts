/**
 * Whether two readings of text are of one document (61.0), by a sample small enough to keep: of pages spread over it, the
 * runs of four words (of six characters in Chinese and Japanese) whose hashes are the smallest. The same runs are then
 * picked wherever they stand, so pages added, taken out or moved change little, and no text can be read back from it.
 */

export interface TextSample {
  /** Pages in the document, and how many of them had text. */
  pages: number;
  withText: number;
  title?: string;
  /** How much of its text was words: of a broken text layer nothing can be said. */
  words: number;
  /** Of each page sampled: its hashes. */
  runs: number[][];
}

export interface SampledText {
  totalPages: number;
  title?: string;
  pages: readonly { text: string }[];
}

const SAMPLED_PAGES = 40;
const SAMPLED_RUNS = 320;
/** Fewer runs than these say nothing. */
const ENOUGH = 24;
/** Less of the sample found than this, and it is another document: in two books on one subject it is 1–3%. */
const OTHER = 0.05;
/** More, and it is this one: of a page recognised twice, badly once, a third is found. */
const SAME = 0.3;
/**
 * More still, and no one need be asked (62.0). A year's edition of a manual has 87–91% of the one before, and a contract
 * from the same form as another as much, which is also what a draft has of what was signed: only the reader knows.
 */
const SURELY = 0.97;
/** More is found of a page that stayed, in a document otherwise written anew. */
const PAGE_STAYED = 0.5;
/** Pages between two pauses. */
const AT_A_TIME = 24;

const TOKEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}\p{M}]+/gu;
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const WORD = /^\p{L}[\p{L}\p{M}]{2,24}$/u;

const mixed = (h: number) => {
  let x = h ^ (h >>> 16);
  x = Math.imul(x, 0x45d9f3b);
  x ^= x >>> 15;
  return x >>> 0;
};

/** A page's runs as hashes, and how many of its tokens are words. */
export function runsOf(text: string): { runs: Set<number>; tokens: number; words: number } {
  const tokens = text.normalize("NFKC").toLowerCase().match(TOKEN) ?? [];
  let words = 0;
  const hashes = tokens.map((token) => {
    if (CJK.test(token) || WORD.test(token)) words += 1;
    let h = 0x811c9dc5;
    for (let i = 0; i < token.length; i += 1) h = Math.imul(h ^ token.charCodeAt(i), 0x01000193);
    return h >>> 0;
  });
  const runs = new Set<number>();
  for (let i = 0; i < tokens.length; i += 1) {
    const length = CJK.test(tokens[i]!) ? 6 : 4;
    if (i + length > tokens.length) continue;
    let h = length;
    for (let j = i; j < i + length; j += 1) h = Math.imul(h ^ hashes[j]!, 0x01000193) + (h >>> 13);
    runs.add(mixed(h));
  }
  return { runs, tokens: tokens.length, words };
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function* readPages(doc: SampledText): AsyncGenerator<ReturnType<typeof runsOf>> {
  for (const [i, page] of doc.pages.entries()) {
    if (i > 0 && i % AT_A_TIME === 0) await pause();
    yield runsOf(page.text);
  }
}

const titleOf = (title?: string) => title?.normalize("NFKC").trim().toLowerCase().slice(0, 200) || undefined;

export async function sampleText(doc: SampledText): Promise<TextSample> {
  const pages: Set<number>[] = [];
  let [tokens, words] = [0, 0];
  for await (const page of readPages(doc)) {
    tokens += page.tokens;
    words += page.words;
    if (page.runs.size > 0) pages.push(page.runs);
  }
  const step = Math.max(1, pages.length / SAMPLED_PAGES);
  const picked = Array.from({ length: Math.min(pages.length, SAMPLED_PAGES) }, (_, i) => pages[Math.floor(i * step)]!);
  const each = Math.max(8, Math.floor(SAMPLED_RUNS / 5 / Math.max(1, picked.length)) * 5);
  const title = titleOf(doc.title);
  return {
    pages: doc.totalPages,
    withText: pages.length,
    ...(title ? { title } : {}),
    words: tokens > 0 ? Math.round((words / tokens) * 100) / 100 : 0,
    runs: picked.map((runs) => [...runs].sort((a, b) => a - b).slice(0, Math.min(each, 64))),
  };
}

/** The whole text of a document, for samples to be looked for in. */
export interface ReadText {
  pages: number;
  withText: number;
  title?: string;
  words: number;
  runs: Set<number>;
}

/** `enough` is asked between pages: no more is read once it says so. */
export async function readText(doc: SampledText, enough?: (runs: ReadonlySet<number>) => boolean): Promise<ReadText> {
  const all = new Set<number>();
  let [tokens, words, withText, read] = [0, 0, 0, 0];
  for await (const page of readPages(doc)) {
    tokens += page.tokens;
    words += page.words;
    if (page.runs.size > 0) withText += 1;
    for (const run of page.runs) all.add(run);
    if (++read % AT_A_TIME === 0 && enough?.(all)) break;
  }
  return { pages: doc.totalPages, withText, title: titleOf(doc.title), words: tokens > 0 ? words / tokens : 0, runs: all };
}

/** How much of `runs` is in the text, 0 to 1. */
export function shareFound(runs: readonly (readonly number[])[], text: ReadonlySet<number>): number {
  const all = runs.flat();
  return all.length === 0 ? 0 : all.filter((run) => text.has(run)).length / all.length;
}

export const surelySame = (sample: TextSample, text: ReadonlySet<number>) => sample.runs.flat().length >= ENOUGH && shareFound(sample.runs, text) >= SAME;

export const unchanged = (sample: TextSample, text: ReadonlySet<number>) => sample.runs.flat().length > 0 && shareFound(sample.runs, text) >= SURELY;

const readable = (t: { pages: number; withText: number; words: number }) => t.withText * 2 >= t.pages && t.words >= 0.4;

/** Whether what was kept may be of another document than this one, which is not surely another (62.0). Of a scan only its pages can be counted. */
export function inDoubt(sample: TextSample, now: ReadText): boolean {
  if (unchanged(sample, now.runs)) return false;
  return sample.pages !== now.pages || (readable(sample) && readable(now));
}

/**
 * `other` only when both can be read and almost nothing of the one is in the other. A scan without text, a broken text
 * layer, and the same title over as many pages are not: one of them may be the other, recognised or mended since.
 */
export function compareText(sample: TextSample, now: ReadText): "same" | "other" | "unknown" {
  if (surelySame(sample, now.runs)) return "same";
  if (!readable(sample) || !readable(now) || sample.runs.flat().length < ENOUGH || now.runs.size < ENOUGH) return "unknown";
  if (sample.title && sample.title === now.title && sample.pages === now.pages) return "unknown";
  if (shareFound(sample.runs, now.runs) >= OTHER) return "unknown";
  const stayed = sample.runs.some((page) => page.length >= 6 && shareFound([page], now.runs) >= PAGE_STAYED);
  return stayed ? "unknown" : "other";
}
