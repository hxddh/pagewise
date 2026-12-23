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
    if (!c.quote || out.has(c.raw)) continue;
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
