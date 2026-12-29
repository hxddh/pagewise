import { claimBefore } from "./answer-tables";
import { extractCitations, type Citation } from "./citations";
import { resolveCitation } from "./citation-check";
import type { CitationMove } from "./citation-fixes";
import { docCache } from "./doc-cache";

/** Letters and digits a quote needs before "on exactly one page" says anything: a Han character says more. */
const MIN_LETTERS = 16;
const MIN_HAN = 8;

const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function distinctive(squashed: string): boolean {
  const han = squashed.match(/\p{Script=Han}/gu)?.length ?? 0;
  return han >= MIN_HAN || squashed.length >= MIN_LETTERS;
}

function onPage(c: Citation, page: number): CitationMove | null {
  const at = c.quote ? c.raw.indexOf(c.quote) : -1;
  if (at < 1) return null;
  const fixed = `〔p${page} ${c.raw.slice(at - 1)}`;
  const [read, ...more] = extractCitations(fixed);
  const same = read && more.length === 0 && read.quote === c.quote && read.pages.length === 1 && read.pages[0] === page;
  return same ? { raw: c.raw, fixed, page } : null;
}

/** `text` squashed, with where each of its characters was. */
function squashedWithPlaces(text: string): { text: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  [...text.matchAll(/[\p{L}\p{N}]/gu)].forEach((m) => {
    for (const ch of m[0].normalize("NFKC").toLowerCase()) {
      out += ch;
      at.push(m.index);
    }
  });
  return { text: out, at };
}

/** The longest run of `claim` that is in `text`: where it starts there, and its length. */
function longestShared(claim: string, text: string): { from: number; length: number } {
  let best = { from: -1, length: 0 };
  for (let i = 0; i + best.length < claim.length; i += 1) {
    while (i + best.length < claim.length) {
      const from = text.indexOf(claim.slice(i, i + best.length + 1));
      if (from < 0) break;
      best = { from, length: best.length + 1 };
    }
  }
  return best;
}

/** A page wins clearly with this much of the sentence, and this much more of it than any other page. */
const SHARE_WON = 0.4;
const SHARE_AHEAD = 0.25;
const MAX_QUOTE = 120;

const figuresIn = (s: string) => new Set(s.match(/\d[\d,.]*\d|\d/g) ?? []);

/** The words before `at` that make the marker there the only one of its kind to match. */
function toldApart(answer: string, c: Citation): string {
  let from = c.index;
  while (from > 0 && c.index - from < 60 && answer.split(answer.slice(from, c.index) + c.raw).length > 2) from -= 1;
  return answer.slice(from, c.index);
}

/**
 * A page number with no quote was believed whatever it said (58.0). Where the sentence is nearly in the words of one
 * other page, and of no other, the citation is that page's, with those words as its quote.
 */
async function quotelessMove(
  answer: string,
  c: Citation,
  pages: ReadonlyArray<{ page: number; text: string }>,
  located: (page: number, quote: string) => Promise<boolean>,
): Promise<CitationMove | null> {
  const claim = claimBefore(answer, c.index);
  const said = squash(claim);
  if (c.pages.length !== 1 || !distinctive(said)) return null;
  const size = /\p{Script=Han}/u.test(said) ? 4 : 12;
  const grams = new Set(Array.from({ length: Math.max(0, said.length - size + 1) }, (_, i) => said.slice(i, i + size)));
  if (grams.size < 6) return null;
  const scored = pages
    .map((p) => {
      const text = squash(p.text);
      return { ...p, share: [...grams].filter((g) => text.includes(g)).length / grams.size };
    })
    .sort((a, b) => b.share - a.share);
  const [best, next] = scored;
  if (!best || best.page === c.pages[0] || best.share < SHARE_WON || (next && best.share - next.share < SHARE_AHEAD)) return null;
  // One sentence with two pages: the other marker has that one already.
  const beside = extractCitations(answer).filter((o) => o.index !== c.index && claimBefore(answer, o.index) === claim);
  if (beside.some((o) => o.pages.includes(best.page))) return null;
  // A figure the page it names has, and the other has not, says the number was right.
  const own = pages.find((p) => p.page === c.pages[0]);
  const [there, here] = [figuresIn(best.text), figuresIn(own?.text ?? "")];
  if ([...figuresIn(claim)].some((f) => here.has(f) && !there.has(f))) return null;
  const page = squashedWithPlaces(best.text);
  const run = longestShared(said, page.text);
  if (!distinctive(page.text.slice(run.from, run.from + run.length))) return null;
  const quote = best.text.slice(page.at[run.from]!, page.at[run.from + run.length - 1]! + 1).replace(/\s+/g, " ").slice(0, MAX_QUOTE);
  if (/["“”〔〕|]/.test(quote) || !(await located(best.page, quote))) return null;
  const before = toldApart(answer, c);
  return { raw: before + c.raw, fixed: `${before}〔p${best.page} "${quote}"〕`, page: best.page };
}

/**
 * A right quote under a wrong page number (48.0). Models copy the words well
 * and count pages badly: the answer was then marked "not found", or the run
 * spent another model call on it. The document says where the words are, so
 * the number is put right without asking — when they are on exactly one page.
 *
 * The answer's citations whose words are not where they say, and are on one other page.
 */
export async function citationMoves(
  path: string,
  totalPages: number,
  answer: string,
  pages: ReadonlyArray<{ page: number; text: string }> = docCache.get(path)?.pages ?? [],
  read?: Parameters<typeof resolveCitation>[3],
): Promise<CitationMove[]> {
  const out = new Map<string, CitationMove>();
  let texts: Array<{ page: number; text: string }> | null = null;
  for (const c of extractCitations(answer)) {
    if (!c.quote) {
      const move = await quotelessMove(answer, c, pages, async (page, quote) =>
        (await resolveCitation(path, totalPages, { pages: [page], quote }, read)).check.status === "located");
      if (move) out.set(move.raw, move);
      continue;
    }
    if (out.has(c.raw)) continue;
    const { status } = (await resolveCitation(path, totalPages, c, read)).check;
    if (status !== "unlocated" && status !== "outOfRange") continue;
    const words = squash(c.quote);
    if (!distinctive(words)) continue;
    texts ??= pages.map((p) => ({ page: p.page, text: squash(p.text) }));
    const holding = texts.filter((p) => p.text.includes(words));
    if (holding.length !== 1) continue;
    const page = holding[0]!.page;
    // The page's own text layer has the last word, as it does for every citation.
    if ((await resolveCitation(path, totalPages, { pages: [page], quote: c.quote }, read)).check.status !== "located") continue;
    const move = onPage(c, page);
    if (move) out.set(c.raw, move);
  }
  return [...out.values()];
}
