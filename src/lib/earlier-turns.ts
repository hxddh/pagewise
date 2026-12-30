/**
 * This conversation's turns that no longer fit the model's window (58.0). The note in their place names the last
 * questions; what was answered could not be had again but by asking the reader. The `search` tool looks here for it.
 */
import { rankPages } from "./ranked-search";

export interface EarlierTurn {
  question: string;
  answer: string;
}

let turns: readonly EarlierTurn[] = [];

export function setEarlierTurns(next: readonly EarlierTurn[]): void {
  turns = next;
}

const MAX_TURNS = 3;
const MAX_ANSWER_CHARS = 1_500;

/** The turns nearest to `terms`, or the last ones when nothing is asked for, with their answers as they stood. */
export function searchEarlierTurns(terms: readonly string[]): { earlier: EarlierTurn[]; note: string } {
  if (turns.length === 0) return { earlier: [], note: "Nothing of this conversation was left out: all of it is above." };
  const pages = turns.map((t, i) => ({ page: i, text: `${t.question}\n${t.answer}` }));
  const found = [...new Set(terms.flatMap((term) => rankPages(pages, term, MAX_TURNS).map((h) => h.page)))].slice(0, MAX_TURNS);
  const chosen = terms.length === 0 ? turns.slice(-MAX_TURNS) : found.map((i) => turns[i]!);
  return {
    earlier: chosen.map(({ question, answer }) => ({
      question: question.slice(0, 300),
      answer: answer.length > MAX_ANSWER_CHARS ? `${answer.slice(0, MAX_ANSWER_CHARS)}…` : answer,
    })),
    note: chosen.length > 0 ? "Your own earlier answers, not the document: cite the document's pages, as they do." : "No earlier turn has these words.",
  };
}
