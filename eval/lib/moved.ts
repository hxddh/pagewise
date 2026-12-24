import { applyCitationMoves } from "../../src/lib/answer-markdown";
import { citationMoves } from "../../src/lib/citation-moves";
import type { DumpDoc } from "./corpus";
import { readFrom, type Recording } from "./score";

/**
 * The same recorded answers, with the page numbers the app would have put
 * right (48.0): what that change is worth on its own, with no model in it.
 */
export async function withMoves(recs: Recording[], docs: Map<string, DumpDoc>): Promise<Recording[]> {
  return Promise.all(
    recs.map(async (r) => {
      const doc = docs.get(r.doc);
      if (!doc || r.error) return r;
      const moves = await citationMoves(doc.id, doc.page_count, r.answer, doc.pages, readFrom(doc));
      return { ...r, answer: applyCitationMoves(r.answer, moves) };
    }),
  );
}
