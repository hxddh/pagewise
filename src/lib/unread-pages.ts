import { searchForAgent } from "../document/search";
import { extractCitations, hasNotInDocumentMark } from "./citations";
import { docCache } from "./doc-cache";
import { compressPageRanges } from "./page-ranges";
import { saysNotInDocument } from "./run-citation-check";

/**
 * "The document does not say" after reading one page of nine, or "let me read
 * pages 2 to 9" as the last word (48.0). Small models stop there; the app can
 * tell which pages this run has seen, and its own search, given the reader's
 * question as asked, names the pages that answer it: in the evaluation's
 * documents the first three hold every page needed for 78 of 83 questions.
 */
const READ_ON_RE =
  /\b(?:let(?:'|’)?s|let me|i(?:'|’)ll|i will|we(?:'|’)ll|we will|i need to|we (?:would )?need to|you (?:might|would|may) need to)\s+(?:\w+\s+){0,3}?(?:read|search|look at|check|review)\b[^.\n]{0,60}\b(?:pages?|sections?|document)\b|(?:接下来|让我|我将|我会|我需要|需要)[^。\n]{0,12}(?:阅读|读取|查看|搜索|查阅)[^。\n]{0,20}(?:页|文档|章节)/i;

/** Whether an answer gives up, or only says what it would read, and quotes nothing. */
export function stopsShort(answer: string): boolean {
  if (extractCitations(answer).some((c) => c.quote)) return false;
  return hasNotInDocumentMark(answer) || saysNotInDocument(answer) || READ_ON_RE.test(answer);
}

/** The pages the question points at that this run has not seen, best first; none when it has seen them. */
export function unreadPagesFor(path: string, question: string, seen: ReadonlySet<number>, limit = 3): number[] {
  const doc = docCache.get(path);
  if (!doc || !question.trim()) return [];
  const hits = searchForAgent(doc.pages, question, 12);
  // Already seen what fits the question best: the answer stands.
  if (hits.length === 0 || seen.has(hits[0]!.page)) return [];
  return [...new Set(hits.map((h) => h.page))].filter((p) => !seen.has(p)).slice(0, limit);
}

export function unreadPagesMessage(pages: readonly number[], seen: ReadonlySet<number>, totalPages: number): string {
  const read = seen.size > 0 ? `only p${compressPageRanges([...seen].sort((a, b) => a - b))}` : "none";
  return (
    `Reading check — of this document's ${totalPages} pages you have read ${read}. ` +
    `The question's words are on pages ${pages.join(", ")}: read those now, then answer the question in the reader's language, ` +
    'citing each fact right after it as 〔pN "exact words from page N"〕. ' +
    "If those pages do not have it either, say so and end that sentence with 〔—〕."
  );
}
