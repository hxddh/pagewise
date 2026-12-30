import { rangesOf } from "./answer-markdown";
import { parseCitation } from "./citations";
import type { CitationMove } from "./citation-fixes";

/**
 * A page copied into the answer (50.0). Asked which terms a licence defines, a
 * small model wrote "here is the content of page 1" and four thousand
 * characters of it. The page is one click away: the copy becomes its citation.
 *
 * Only words that are the page's, in one run, outside any citation or quotation,
 * and never when the reader asked for the text itself. It must be most of the
 * page: eight conditions listed as the clause words them are an answer, and are
 * long too. So is whatever a cited line introduces.
 */
const MIN_CHARS = 900;
const MIN_HAN = 400;
const MIN_SHARE = 0.6;

/** "These are the conditions 〔p5 "…"〕:" */
const CITED_LEAD_IN_RE = /〔p[^〕]*〕[^\p{L}\p{N}]*[:：][^\p{L}\p{N}]*$/u;

/** "Give me the original text", "translate this page", "quote the clause": the words are the answer. */
const WANTS_TEXT_RE =
  /原文|全文|逐字|逐句|照抄|抄录|摘录|摘抄|转录|誊|翻译|译成|译为|完整(?:的)?(?:内容|文字|条款)|verbatim|word[- ]for[- ]word|transcri|translat|full text|entire (?:text|page|section|clause)|whole (?:text|page|section|clause)|(?:exact|original) (?:text|words|wording)|\b(?:copy|quote|extract|reproduce|print|show)\b/i;

const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const SHINGLE = 24;

/** Whether nearly all of `block` is on the page, allowing for a link or a hyphen written differently. */
function copiedFrom(block: string, page: string): boolean {
  if (block.length < SHINGLE) return page.includes(block);
  let seen = 0;
  let hit = 0;
  for (let i = 0; i + SHINGLE <= block.length; i += SHINGLE / 2) {
    seen += 1;
    if (page.includes(block.slice(i, i + SHINGLE))) hit += 1;
  }
  return hit / seen >= 0.8;
}

/** `answer`'s copied pages, each as the citation that stands in its place. */
export function pageDumps(answer: string, pages: ReadonlyArray<{ page: number; text: string }>, question: string): CitationMove[] {
  if (answer.length < MIN_HAN || WANTS_TEXT_RE.test(question)) return [];
  const blocks: Array<{ start: number; end: number; words: string }> = [];
  const made = rangesOf(answer, "list", "table", "blockquote", "code", "inlineCode");
  for (const m of answer.matchAll(/[^\n](?:[^\n]|\n(?!\s*\n))*/g)) {
    const end = m.index + m[0].length;
    // A citation, a quotation, a list, a table or code is the answer's own doing.
    const own = m[0].includes("〔p") || made.some(([from, to]) => from < end && to > m.index);
    blocks.push({ start: m.index, end, words: own ? "" : squash(m[0]) });
  }
  const out: CitationMove[] = [];
  for (const { page, text } of pages) {
    const whole = squash(text);
    if (whole.length < MIN_HAN) continue;
    for (let i = 0; i < blocks.length; i += 1) {
      if (blocks[i]!.words.length < SHINGLE || !copiedFrom(blocks[i]!.words, whole)) continue;
      let last = i;
      for (let j = i + 1; j < blocks.length && blocks[j]!.words && copiedFrom(blocks[j]!.words, whole); j += 1) last = j;
      const raw = answer.slice(blocks[i]!.start, blocks[last]!.end);
      const han = raw.match(/\p{Script=Han}/gu)?.length ?? 0;
      const introduced = i > 0 && CITED_LEAD_IN_RE.test(answer.slice(blocks[i - 1]!.start, blocks[i - 1]!.end));
      const mostOfPage = squash(raw).length >= whole.length * MIN_SHARE;
      if (!introduced && mostOfPage && (raw.length >= MIN_CHARS || han >= MIN_HAN) && !out.some((m) => m.raw.includes(raw))) out.push({ raw, fixed: `〔p${page}〕`, page });
      i = last;
    }
  }
  return out;
}

/** What a marker in other brackets holds: a page, and words between quotation marks of a pair. */
const PAGE = String.raw`(?:p{1,2}\.?\s*\d+(?:\s*[-–—]\s*\d+)?|第\s*\d+(?:\s*[-–—至到]\s*\d+)?\s*页)`;
const QUOTED = String.raw`(?:"[^"\n〔〕]{4,}"|“[^”\n〔〕]{4,}”|「[^」\n〔〕]{4,}」|『[^』\n〔〕]{4,}』)`;
const OTHER_BRACKETS_RE = new RegExp(
  [["\\[", "\\](?!\\()"], ["【", "】"], ["（", "）"], ["\\(", "\\)"]].map(([open, close]) => `(?<!\\])${open}\\s*(${PAGE}\\s*[:：,，]?\\s*${QUOTED})\\s*${close}`).join("|"),
  "gi",
);

/** `[p3 "the page's words"]`: a citation in the wrong brackets, which was shown as text and checked by nothing (50.0); also in `【】`, `（）` and with “curly” quotation marks (58.0). */
export function bracketCitations(answer: string): CitationMove[] {
  return [...answer.matchAll(OTHER_BRACKETS_RE)].flatMap((m) => {
    const inner = m.slice(1).find((x) => x !== undefined)!;
    const page = parseCitation(inner)?.pages[0];
    return page ? [{ raw: m[0], fixed: `〔${inner}〕`, page }] : [];
  });
}
