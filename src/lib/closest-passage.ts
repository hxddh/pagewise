import type { PageText } from "./types";
import { rankPages, tokenize } from "./ranked-search";
import { extractCitations } from "./citations";
import { absencesIn } from "./run-citation-check";

/**
 * "The document does not say" is the one claim no quote can be checked for (58.0). The passage nearest to the question
 * is shown beside it, for the reader to judge: nothing is corrected.
 */
export interface ClosestPassage {
  page: number;
  quote: string;
}

const MIN_CHARS = 12;
const MAX_CHARS = 160;
/** As many pages are read sentence by sentence: those nearest to the question, in a longer document. */
const PAGES = 12;
/** How much of what was asked the passage has to speak of. Chinese is counted by pairs of characters, many of no word. */
const SHARE = 0.5;
const SHARE_CJK = 0.3;

const sentencesOn = (page: PageText) =>
  page.text
    .split(/(?<=[。；！？])|(?<=[.;!?])\s+(?=\p{Lu})|\n{2,}/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= MIN_CHARS && !s.startsWith("#"))
    .map((text) => ({ page: page.page, text }));

/** Null when the answer denies nothing, cites that page already, or nothing in the document is near the question. */
export function closestPassage(pages: readonly PageText[], question: string, answer: string): ClosestPassage | null {
  if (absencesIn(answer).length === 0) return null;
  const near = pages.length > PAGES ? new Set(rankPages([...pages], question, PAGES).map((h) => h.page)) : null;
  const sentences = pages.filter((p) => !near || near.has(p.page)).flatMap(sentencesOn);
  const [best] = rankPages(sentences.map((s, i) => ({ page: i, text: s.text })), question, 1);
  if (!best) return null;
  const asked = new Set(tokenize(question)).size;
  const share = /\p{Script=Han}/u.test(question) ? SHARE_CJK : SHARE;
  if (best.terms.length < 2 || best.terms.length < asked * share) return null;
  const { text, page } = sentences[best.page]!;
  if (extractCitations(answer).some((c) => c.pages.includes(page))) return null;
  return { page, quote: text.slice(0, MAX_CHARS).trim() };
}
