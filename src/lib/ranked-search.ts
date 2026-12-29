import { queryFigures } from "./figure-search";
import { stripLatinDiacritics } from "./document-search";
import { markdownToPlainText } from "./markdown-text";
import type { PageText } from "./types";

const CJK = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]/;
const WORD = /[\p{L}\p{N}]+/gu;
const LINE_WRAP_JOIN = /([\p{L}])(?:\u00AD\s*|[-‐‑]\s+)([\p{L}])/gu;
const HYPHEN = /[\u00AD\-‐‑\uFE63\uFF0D]/;
const CJK_SPACE_JOIN = /([㐀-䶿一-鿿豈-﫿぀-ヿ가-힯])\s+([㐀-䶿一-鿿豈-﫿぀-ヿ가-힯])/gu;

const STOP = new Set(
  (
    "a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its " +
    "may might must no not of on or our shall she should so such than that the their them then there these they this " +
    "those to was we were what when where which who will with would you your about any all also each other page pages " +
    "的 了 和 是 在 与 及 或 等 对 由 中 为 以 之 其 于 被 并 该 此 这 那 有"
  ).split(" "),
);

/**
 * What makes a Chinese query a question, and is not on the page that answers it (54.0). Written without
 * spaces, it was half of the query's character pairs: "尾款什么时候付" found nothing at all.
 */
const CJK_QUESTION =
  /什么时候|什么时间|什么|啥时候|为什么|为何|怎么样|怎么|怎样|如何|哪里|哪儿|哪些|哪个|哪天|多长时间|多久|多少钱|多少|几天|几个月|有没有|能不能|可不可以|可以|是不是|是否|需要|应该|请问|一下|谁|(?:吗|呢|吧|了|的)(?=\s|[?？。，,]|$)/g;

const IRREGULAR_STEMS: Record<string, string> = {
  paid: "pay",
  withheld: "withhold",
  held: "hold",
  kept: "keep",
  written: "write",
  bound: "bind",
  lost: "lose",
  sent: "send",
  sold: "sell",
  made: "make",
  given: "give",
  taken: "take",
  found: "find",
  known: "know",
  shown: "show",
  broken: "break",
  chosen: "choose",
  fallen: "fall",
  grown: "grow",
  risen: "rise",
  spent: "spend",
  liabilities: "liabil",
  liability: "liabil",
  liable: "liabil",
  indemnification: "indemnif",
  indemnify: "indemnif",
  indemnifies: "indemnif",
  indemnified: "indemnif",
  indemnity: "indemnif",
  indemnities: "indemnif",
  termination: "terminat",
  terminate: "terminat",
  terminated: "terminat",
  terminates: "terminat",
  terminating: "terminat",
  acquisition: "acquir",
  acquisitions: "acquir",
  acquire: "acquir",
  acquired: "acquir",
  acquiring: "acquir",
  confidentiality: "confident",
  confidential: "confident",
  modifications: "modif",
  modification: "modif",
  modify: "modif",
  modified: "modif",
  modifies: "modif",
  notifications: "notif",
  notification: "notif",
  notify: "notif",
  notified: "notif",
};

/** `quickly` → `quick`; a word too short to be an adverb keeps its `-ly`. */
function stripLy(word: string): string {
  return word.endsWith("ly") && word.length - 2 >= 4 ? word.slice(0, -2) : word;
}

/** Doubled final consonants that inflection adds: `shipp(ed)`, `plann(ing)`, `committ(ed)`. */
const UNDOUBLE = /([aeiou])(bb|dd|gg|mm|nn|pp|rr|tt)$/;

/**
 * The stem of what is left once `-ed`/`-ing` is cut off, so the inflected
 * form meets its base word (v43.1): `shipp` -> `ship`, `suppli` -> `supply`
 * -> `supp`, `leas` -> `lease`, `us` -> `use`, `mak` -> `make`.
 */
function inflectedBase(base: string): string {
  if (UNDOUBLE.test(base) && base.length >= 4) return base.slice(0, -1);
  if (base.endsWith("i")) return stripLy(`${base.slice(0, -1)}y`);
  // A short open syllable lost its silent `e`: `us(ing)`, `mak(ing)`, `dat(ed)`, `leas(ing)`.
  if (/^[^aeiou]*[aeiou][^aeiouwxy]$/.test(base) || /[^aeiou][aeiou]?[aeiou][cgsvz]$/.test(base)) {
    return `${base}e`;
  }
  return stripLy(base);
}

/**
 * A final silent `e` is dropped from every stem of five letters or more, so
 * `lease`, `leases`, `leased` and `leasing` meet on `leas` whichever of them
 * kept the `e` (v43.1). Four-letter stems keep it: `make`, `use`, `fee`.
 */
function dropSilentE(stemmed: string): string {
  return stemmed.length >= 5 && stemmed.endsWith("e") && !stemmed.endsWith("ee") ? stemmed.slice(0, -1) : stemmed;
}

function stem(word: string): string {
  return dropSilentE(stemRaw(word));
}

function stemRaw(word: string): string {
  if (word.length < 4 || /\d/.test(word)) return word;
  const irregular = IRREGULAR_STEMS[word];
  if (irregular) return irregular;
  if (word.length === 4) {
    if (word === "used" || word === "uses") return "use";
    return word;
  }
  if (word.endsWith("ations") && word.length - 6 >= 4) return word.slice(0, -5);
  if (word.endsWith("ation") && word.length - 5 >= 4) return word.slice(0, -4);
  if (word.endsWith("ments") && word.length - 5 >= 4) return word.slice(0, -5);
  if (word.endsWith("ment") && word.length - 4 >= 4) return word.slice(0, -4);
  if (word.endsWith("ings") && word.length - 4 >= 3) return inflectedBase(word.slice(0, -4));
  // `using`, `owing`: a two-letter base with a vowel is still a word (`use`, `owe`).
  if (word.endsWith("ing") && (word.length - 3 >= 3 || /[aeiou]/.test(word.slice(0, -3)))) {
    return inflectedBase(word.slice(0, -3));
  }
  if (word.endsWith("ies") && word.length - 3 >= 3) {
    // The singular goes through the same `-ly` rule its own spelling would,
    // so `supplies`/`supply`, `families`/`family` and `assemblies`/`assembly`
    // meet on one stem again (v42.1). 42.0's adverb rule cut `supply` to
    // `supp` while `supplies` stopped at `supply`, and a search for "supply"
    // found nothing on a page that said "supplies".
    return stripLy(`${word.slice(0, -3)}y`);
  }
  if (/(?:sh|ch|x|z|ss)es$/.test(word) && word.length - 2 >= 3) return word.slice(0, -2);
  if (word.endsWith("eed")) return word.slice(0, -1);
  if (word.endsWith("ed") && word.length - 2 >= 3) return inflectedBase(word.slice(0, -2));
  if (word.endsWith("ly")) return stripLy(word);
  // `analyses`/`analysis`, `hypotheses`/`hypothesis`: one stem, the singular's.
  if (/(?:yses|theses)$/.test(word)) return `${word.slice(0, -2)}is`;
  // `focus`, `status`, `analysis`, `basis` are singular: their `s` stays.
  if (word.endsWith("s") && !/(?:ss|us|is)$/.test(word) && word.length - 1 >= 3) {
    return word.slice(0, -1);
  }
  return word;
}

export interface TokenizeOptions {
  /** Join OCR/PDF spaces between adjacent CJK characters. Default true (for pages); false for user queries so space-separated CJK terms stay distinct. */
  joinCjkSpaces?: boolean;
  /** Also emit individual words from hyphenated line wraps (`web- proxy` -> `webproxy`, `web`, `proxy`). */
  includeHyphenParts?: boolean;
}

/** Runs between ASCII punctuation and spaces: every letter-or-digit word lies inside one. */
const CANDIDATE = /[^\x00-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f]+/g;
const ASCII_WORD = /^[a-z0-9]+$/i;

/**
 * The words `WORD` finds, in order, without running a Unicode-property regex
 * over plain ASCII (five times slower; most of a book's index time).
 */
function* words(text: string): Generator<string> {
  for (const run of text.match(CANDIDATE) ?? []) {
    if (ASCII_WORD.test(run)) yield run;
    else for (const m of run.matchAll(WORD)) yield m[0];
  }
}

/** Any accented Latin letter or loose combining mark: most pages have none, and skip the fold. */
const MAY_HAVE_ACCENT = /[\u00c0-\u02af\u0300-\u036f\u1e00-\u1eff]/;

/**
 * NFKC, lowercase, and Latin accents dropped (`Société` -> `societe`, v43.1).
 * Only a mark on a Latin letter goes: `が` and Hangul come back as they were.
 */
export function foldTerm(text: string): string {
  const lower = text.normalize("NFKC").toLowerCase();
  if (!MAY_HAVE_ACCENT.test(lower)) return lower;
  return lower
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .replace(/[\u00c0-\u02af\u1e00-\u1eff]/g, stripLatinDiacritics);
}

/** A compound written with a hyphen and no space: `co-operation`, `e-mail`, `non-compete`. */
const COMPOUND = /(?<![\p{L}\p{N}])\p{L}+(?:[-‐‑]\p{L}+)+(?![\p{L}\p{N}])/gu;

export function tokenize(text: string, options?: TokenizeOptions): string[] {
  const out: string[] = [];
  const joinCjk = options?.joinCjkSpaces ?? true;
  // Both hyphen passes need a hyphen; most pages have none.
  const hyphenated = HYPHEN.test(text);
  if (options?.includeHyphenParts && hyphenated) {
    // Anchored at a word start: unanchored, `[\p{L}]{2,}` retried every shorter
    // prefix at every letter — quadratic in word length, most of a book's index time.
    for (const hm of foldTerm(text).matchAll(/(?<!\p{L})(\p{L}{2,})(?:\u00AD\s*|[-‐‑]\s+)(\p{L}{2,})/gu)) {
      const a = hm[1]!;
      const b = hm[2]!;
      if (!CJK.test(a) && !STOP.has(a)) out.push(stem(a));
      if (!CJK.test(b) && !STOP.has(b)) out.push(stem(b));
    }
  }
  if (hyphenated) {
    // The compound as one word too, so "cooperation" finds "co-operation" and back (v43.1).
    for (const cm of foldTerm(text).matchAll(COMPOUND)) {
      const whole = cm[0].replace(/[-‐‑]/g, "");
      if (!CJK.test(whole)) out.push(stem(whole));
    }
  }
  let joined = hyphenated ? text.replace(LINE_WRAP_JOIN, "$1$2") : text;
  if (joinCjk) {
    for (;;) {
      const next = joined.replace(CJK_SPACE_JOIN, "$1$2");
      if (next === joined) break;
      joined = next;
    }
  }
  for (const word of words(foldTerm(joined))) {
    if (!CJK.test(word)) {
      if ((word.length >= 2 || /^\d$/.test(word)) && !STOP.has(word)) out.push(stem(word));
      continue;
    }
    for (const part of word.match(/[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]+|[^㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]+/g) ?? []) {
      if (!CJK.test(part)) {
        if ((part.length >= 2 || /^\d$/.test(part)) && !STOP.has(part)) out.push(stem(part));
        continue;
      }
      const chars = [...part];
      if (chars.length === 1) {
        if (!STOP.has(chars[0]!)) out.push(chars[0]!);
        continue;
      }
      for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i]! + chars[i + 1]!);
    }
  }
  return out;
}

function cjkUnigrams(text: string): string[] {
  const out: string[] = [];
  for (const m of text.normalize("NFKC").matchAll(/[㐀-䶿一-鿿豈-﫿぀-ヿ가-힯]{2,}/g)) {
    for (const ch of m[0]) {
      if (!STOP.has(ch)) out.push(`\0${ch}`);
    }
  }
  return out;
}

interface Index {
  plain: string[];
  tf: Map<string, number>[];
  headingTerms: Set<string>[];
  df: Map<string, number>;
  uniTf: Map<string, number>[];
  uniDf: Map<string, number>;
  lengths: number[];
  avgLength: number;
}

interface TokenizedPageEntry {
  plain: string;
  tf: Map<string, number>;
  headingTerms: Set<string>;
  uniTf: Map<string, number>;
  length: number;
}

const HEADING_LINE_RE =
  /^(?:#{1,4}\s+.+|\*\*[^*\n]{2,90}\*\*|第[一二三四五六七八九十百零〇\d]+[条章节回]\s+\S.{0,60}|(?:ARTICLE|SECTION|SCHEDULE|EXHIBIT|APPENDIX)\s+(?:[IVX\d]+[A-Z]?|[A-Z])\b[^\n]{0,60}|\d+(?:\.\d+)*\.?\s+[A-Z\u4e00-\u9fff][^\n]{1,70})$/;

const RUN_IN_HEADING_RE =
  /^(\d+(?:\.\d+)*\.\s+[A-Z][A-Za-z0-9 ,/&'-]{2,60})\.(?:\s|$)/;

function extractHeadingTokens(rawMarkdown: string): Set<string> {
  const out = new Set<string>();
  const lines = rawMarkdown.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed || trimmed.startsWith("|")) continue;
    if (trimmed.length <= 100) {
      const underlined =
        i + 1 < lines.length && /^[-=]{3,}\s*$/.test(lines[i + 1]!.trim());
      if (HEADING_LINE_RE.test(trimmed) || underlined) {
        const plainLine = markdownToPlainText(trimmed);
        for (const t of tokenize(plainLine, { joinCjkSpaces: true, includeHyphenParts: true })) {
          out.add(t);
        }
        continue;
      }
    }
    const runIn = RUN_IN_HEADING_RE.exec(trimmed);
    if (runIn) {
      for (const t of tokenize(runIn[1]!, { joinCjkSpaces: true, includeHyphenParts: true })) {
        out.add(t);
      }
    }
  }
  return out;
}

const MAX_PAGE_TOKEN_CACHE = 2_000;
const pageTokenCache = new Map<string, TokenizedPageEntry>();

function tokenizePageEntry(rawMarkdown: string): TokenizedPageEntry {
  const hit = pageTokenCache.get(rawMarkdown);
  if (hit) {
    pageTokenCache.delete(rawMarkdown);
    pageTokenCache.set(rawMarkdown, hit);
    return hit;
  }
  const plain = markdownToPlainText(rawMarkdown);
  const headingTerms = extractHeadingTokens(rawMarkdown);
  const tf = new Map<string, number>();
  let length = 0;
  for (const t of tokenize(plain, { joinCjkSpaces: true, includeHyphenParts: true })) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
    length += 1;
  }
  const uniTf = new Map<string, number>();
  for (const u of cjkUnigrams(plain)) {
    uniTf.set(u, (uniTf.get(u) ?? 0) + 1);
  }
  const entry: TokenizedPageEntry = { plain, tf, headingTerms, uniTf, length };
  pageTokenCache.set(rawMarkdown, entry);
  while (pageTokenCache.size > MAX_PAGE_TOKEN_CACHE) {
    const oldest = pageTokenCache.keys().next().value;
    if (oldest === undefined) break;
    pageTokenCache.delete(oldest);
  }
  return entry;
}

const indexCache = new WeakMap<PageText[], Index>();

function indexOf(pages: PageText[]): Index {
  const hit = indexCache.get(pages);
  if (hit) return hit;
  const entries = pages.map((p) => tokenizePageEntry(p.text));
  const plain = entries.map((e) => e.plain);
  const tf = entries.map((e) => e.tf);
  const headingTerms = entries.map((e) => e.headingTerms);
  const df = new Map<string, number>();
  for (const counts of tf) for (const t of counts.keys()) df.set(t, (df.get(t) ?? 0) + 1);

  const uniTf = entries.map((e) => e.uniTf);
  const uniDf = new Map<string, number>();
  for (const counts of uniTf) for (const u of counts.keys()) uniDf.set(u, (uniDf.get(u) ?? 0) + 1);

  const lengths = entries.map((e) => e.length);
  const totalLen = lengths.reduce((a, b) => a + b, 0);
  const avgLength = totalLen / Math.max(1, lengths.length) || 1;
  const index = { plain, tf, headingTerms, df, uniTf, uniDf, lengths, avgLength };
  indexCache.set(pages, index);
  return index;
}

export interface RankedHit {
  page: number;
  score: number;
  snippet: string;
  terms: string[];
  /** The query's figure is on the page in another writing (57.0). */
  figure?: true;
}

export interface RankSection {
  title: string;
  page: number;
}

const K1 = 1.2;
const B = 0.75;
const UNI_WEIGHT = 0.32;
const HEADING_BOOST = 1.25;

/**
 * Compute a calibrated proximity multiplier based on the highest fraction of
 * distinct query terms that co-occur inside a single paragraph-sized window
 * (<= 240 chars) on the page (42.0).
 */
function proximityMultiplier(
  plain: string,
  foundTerms: readonly string[],
  totalTerms: number,
): number {
  if (foundTerms.length < 2 || totalTerms < 2) return 1;
  const lower = plain.toLowerCase();
  const sample = foundTerms.slice(0, 6);
  const occurrences: Array<{ pos: number; termIdx: number }> = [];
  for (let ti = 0; ti < sample.length; ti += 1) {
    const t = sample[ti]!;
    const isAscii = /^[a-z0-9]+$/.test(t);
    let from = 0;
    let count = 0;
    while (count < 8) {
      const idx = lower.indexOf(t, from);
      if (idx < 0) break;
      if (!isAscii || idx === 0 || !/[a-z0-9]/.test(lower[idx - 1]!)) {
        occurrences.push({ pos: idx, termIdx: ti });
        count += 1;
      }
      from = idx + Math.max(1, t.length);
    }
  }
  if (occurrences.length < 2) return 1;
  occurrences.sort((a, b) => a.pos - b.pos);
  const WINDOW = 240;
  let bestDistinct = 1;
  let bestTight = false;
  for (let i = 0; i < occurrences.length; i += 1) {
    const startPos = occurrences[i]!.pos;
    const seen = new Set<number>([occurrences[i]!.termIdx]);
    let lastNonAdjacent = startPos;
    let maxDist = 0;
    for (let j = i + 1; j < occurrences.length; j += 1) {
      const dist = occurrences[j]!.pos - startPos;
      if (dist > WINDOW) break;
      // Ignore immediately overlapping CJK bigrams of the same 3-char substring (offset delta 1).
      if (occurrences[j]!.pos - lastNonAdjacent >= 2) {
        seen.add(occurrences[j]!.termIdx);
        lastNonAdjacent = occurrences[j]!.pos;
        maxDist = dist;
      }
    }
    if (seen.size > bestDistinct) {
      bestDistinct = seen.size;
      bestTight = maxDist <= 90;
    } else if (seen.size === bestDistinct && maxDist <= 90) {
      bestTight = true;
    }
  }
  if (bestDistinct < 2) return 1;
  const coverage = bestDistinct / Math.min(totalTerms, sample.length);
  return 1 + 0.14 * coverage + (bestTight ? 0.04 : 0);
}

export function rankPages(
  pages: PageText[],
  query: string,
  limit = 12,
  sections: readonly RankSection[] = [],
): RankedHit[] {
  const asked = query.replace(CJK_QUESTION, " ").trim() || query;
  const all = [...new Set(tokenize(asked, { joinCjkSpaces: false }))];
  // A lone character is found by itself, not as a word: pages are indexed by pairs.
  const lone = all.filter((t) => t.length === 1 && CJK.test(t));
  const terms = lone.length < all.length ? all.filter((t) => !lone.includes(t)) : all;
  if (terms.length === 0 || pages.length === 0) return [];
  const uniTerms = [...new Set([...cjkUnigrams(asked), ...lone.map((ch) => `\0${ch}`)])];
  const index = indexOf(pages);
  const n = pages.length;
  // The query's figures by what they are worth, however a page writes them (57.0).
  const figures = queryFigures(asked).map((figure) => {
    const counts = index.plain.map(figure.countIn);
    const spelled = new Set(tokenize(figure.written, { joinCjkSpaces: false }));
    return { ...figure, counts, df: counts.filter(Boolean).length, spelled: terms.filter((t) => spelled.has(t)) };
  });
  const need = Math.max(1, Math.ceil(terms.length / 2));
  const needUni = uniTerms.length > 0 ? Math.max(1, Math.ceil(uniTerms.length / 2)) : Infinity;

  // Map bookmark title tokens to their anchor pages so outline headings participate in BM25 (42.0).
  const bookmarkTermsByPage = new Map<number, Set<string>>();
  for (const s of sections) {
    let set = bookmarkTermsByPage.get(s.page);
    if (!set) {
      set = new Set<string>();
      bookmarkTermsByPage.set(s.page, set);
    }
    for (const t of tokenize(s.title, { joinCjkSpaces: true, includeHyphenParts: true })) {
      set.add(t);
    }
  }

  const tier1: RankedHit[] = [];
  const tier2: RankedHit[] = [];

  for (let i = 0; i < n; i += 1) {
    const pageNum = pages[i]!.page;
    const counts = index.tf[i]!;
    const headings = index.headingTerms[i]!;
    const bookmarkTerms = bookmarkTermsByPage.get(pageNum);
    const lenNorm = K1 * (1 - B + (B * index.lengths[i]!) / index.avgLength);
    let primaryScore = 0;
    const found: string[] = [];
    for (const term of terms) {
      const f = counts.get(term) ?? 0;
      const inBookmark = bookmarkTerms?.has(term) ?? false;
      if (f === 0 && !inBookmark) continue;
      found.push(term);
      const df = index.df.get(term) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const effFreq = f + (inBookmark ? 1 : 0);
      const boost = headings.has(term) || inBookmark ? HEADING_BOOST : 1;
      primaryScore += boost * idf * ((effFreq * (K1 + 1)) / (effFreq + lenNorm));
    }

    // A figure in another writing stands for the words the query wrote it in; a page with those very words has both scores.
    const stated = new Set(found);
    const surfaces: string[] = [];
    for (const { counts, df, spelled, surfaceIn } of figures) {
      const f = counts[i]!;
      if (f === 0) continue;
      primaryScore += Math.log(1 + (n - df + 0.5) / (df + 0.5)) * ((f * (K1 + 1)) / (f + lenNorm));
      if (spelled.every((t) => stated.has(t))) continue;
      for (const t of spelled) stated.add(t);
      const said = surfaceIn(index.plain[i]!);
      if (said) surfaces.push(said.toLowerCase());
    }

    let uniScore = 0;
    const foundUni: string[] = [];
    if (uniTerms.length > 0) {
      const uCounts = index.uniTf[i]!;
      for (const u of uniTerms) {
        const f = uCounts.get(u) ?? 0;
        if (f === 0) continue;
        foundUni.push(u.slice(1));
        const df = index.uniDf.get(u) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        uniScore += UNI_WEIGHT * idf * ((f * (K1 + 1)) / (f + lenNorm));
      }
    }

    const prox = found.length >= 2 ? proximityMultiplier(index.plain[i] ?? "", found, terms.length) : 1;
    const total = (primaryScore + uniScore) * prox;

    const shown = [...surfaces, ...found];
    const figure = surfaces.length > 0 ? ({ figure: true } as const) : {};
    if (stated.size >= need) {
      tier1.push({
        page: pageNum,
        score: total,
        snippet: "",
        terms: shown,
        ...figure,
      });
    } else if (stated.size >= 1 || foundUni.length >= needUni) {
      tier2.push({
        page: pageNum,
        score: total,
        snippet: "",
        terms: shown.length > 0 ? shown : foundUni,
        ...figure,
      });
    }
  }

  tier1.sort((a, b) => b.score - a.score || a.page - b.page);
  tier2.sort((a, b) => b.score - a.score || a.page - b.page);

  let combined: RankedHit[];
  if (tier1.length === 0) {
    combined = tier2;
  } else if (tier1.length < Math.min(limit, 3) && terms.length <= 4) {
    const minBackfillScore = tier1[0]!.score * 0.05;
    const backfill = tier2.filter(
      (h) => h.terms.length >= Math.max(1, need - 1) && h.score >= minBackfillScore,
    );
    combined = [...tier1, ...backfill];
  } else {
    combined = tier1;
  }
  const top = combined.slice(0, limit);
  for (const hit of top) {
    const i = pages.findIndex((p) => p.page === hit.page);
    hit.snippet = snippetFor(index.plain[i] ?? "", hit.terms, index);
  }
  return top;
}

function findSurfaceMatch(text: string, term: string): { at: number; len: number } | null {
  const lower = text.toLowerCase();
  const direct = lower.indexOf(term);
  if (direct >= 0) return { at: direct, len: term.length };

  // Match surface word forms whose stem equals `term` (e.g. `indemnities` -> `indemnity`,
  // `used` -> `use`) so the snippet centers on the actual hit instead of offset 0.
  for (const m of text.matchAll(WORD)) {
    const norm = foldTerm(m[0]);
    if (norm === term || stem(norm) === term || norm.startsWith(term)) {
      return { at: m.index!, len: m[0].length };
    }
  }
  if (CJK.test(term) && term.length >= 2) {
    const first = lower.indexOf(term[0]!);
    if (first >= 0) return { at: first, len: term.length };
  }
  return null;
}

/**
 * Center the snippet around the highest-coverage multi-term window on the page
 * (falling back to the rarest term when terms are dispersed, 42.0).
 */
function snippetFor(text: string, terms: string[], index: Index, radius = 90): string {
  const rarest = [...terms].sort(
    (a, b) =>
      (index.df.get(a) ?? index.uniDf.get(`\0${a}`) ?? 0) -
      (index.df.get(b) ?? index.uniDf.get(`\0${b}`) ?? 0),
  );
  const hits: Array<{ at: number; len: number; weight: number }> = [];
  for (const term of rarest.slice(0, 6)) {
    const hit = findSurfaceMatch(text, term);
    if (hit) {
      const df = index.df.get(term) ?? index.uniDf.get(`\0${term}`) ?? 1;
      hits.push({ ...hit, weight: 1 / Math.log2(df + 2) });
    }
  }
  let at = 0;
  let len = 0;
  if (hits.length > 0) {
    let bestScore = -1;
    for (const anchor of hits) {
      const winStart = anchor.at - radius;
      const winEnd = anchor.at + anchor.len + radius;
      let score = 0;
      for (const h of hits) {
        if (h.at >= winStart && h.at <= winEnd) score += h.weight;
      }
      if (score > bestScore) {
        bestScore = score;
        at = anchor.at;
        len = anchor.len;
      }
    }
  }
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + len + radius);
  const chunk = text.slice(start, end).replace(/\s+/g, " ").trim();
  return start > 0 ? `…${chunk}` : chunk;
}
