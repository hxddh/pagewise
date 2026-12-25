/**
 * The margin column's sentences per page (20.0), apart from `page-citations.ts`
 * since 42.x: it reads every sentence's state through `answer-sentences.ts`,
 * which is the verification engine (`citation-check.ts`, `quantities.ts`), and
 * the app shell imports `page-citations.ts` at boot. `App` loads this module
 * with `import()` once a document's answers cite something.
 */
import type { UIMessage } from "ai";
import { ATTENTION_STATES, sentenceStates } from "./answer-sentences";
import { visibleText } from "./conversation-search";
import type { AnswerNote } from "./page-citations";

/**
 * The margin column's entries per page: every sentence of every answer that
 * cites that page, with the state its evidence put it in.
 *
 * A sentence citing several pages is one entry per page — it talks about each
 * of them — and the same sentence never lands twice on the same page. Read
 * from the sentence table the footer counts (`answer-sentences.ts`), so the
 * column, the line under the answer and the record's "keep the verified
 * sentences" all speak of the same sentences.
 */
export function answerNotesByPage(
  path: string,
  messages: readonly UIMessage[],
): Map<number, AnswerNote[]> {
  const out = new Map<number, AnswerNote[]>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const text = visibleText(message);
    if (!text) continue;
    for (const row of sentenceStates(path, text)) {
      const pages = new Set<number>();
      for (const citation of row.sentence.citations) {
        for (const page of citation.pages) pages.add(page);
      }
      for (const page of pages) {
        const list = out.get(page) ?? [];
        list.push({
          messageId: message.id,
          page,
          text: row.sentence.text,
          state: row.state,
          reason: row.reason,
          ...(row.unstated ? { unstated: row.unstated } : {}),
          ...(row.clause && ATTENTION_STATES.includes(row.state) ? { clause: row.clause } : {}),
          citations: row.sentence.citations,
        });
        out.set(page, list);
      }
    }
  }
  return out;
}
