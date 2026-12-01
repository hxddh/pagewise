import { extractCitations } from "./citations";
import { checkCitation, withClaim } from "./citation-check";
import { claimBefore, coCitationsBefore } from "./answer-tables";

/**
 * Citations checked inside the run that wrote them (v33).
 *
 * Every quote in an answer is located on the page it cites — deterministic, no
 * second model, no word lists. Until v33 a quote that was not there was shown
 * to the reader as a red chip and told to the model on the *next* question.
 * Now, when an answer ends with quotes that are not on their pages, or with a
 * figure its quote does not state, the run gets one more step to fix them
 * itself: the app's note arrives as a steering message (agent-steering.ts),
 * tagged so the transcript shows it as the citation check, not as the reader.
 */
export const CITATION_CHECK_ID = "citation-check";

/** Whether a steering message is the app's citation check rather than the reader's words. */
export function isCitationCheckMessage(id: string): boolean {
  return id.startsWith(CITATION_CHECK_ID);
}

export interface CitationProblem {
  raw: string;
  why: "not on the page" | "page out of range" | "figures not in the passage";
  unstated?: string[];
}

/** The citations in `answer` that do not hold, read against the document at `path`. */
export async function citationProblems(path: string, totalPages: number, answer: string): Promise<CitationProblem[]> {
  const out: CitationProblem[] = [];
  const quoted = extractCitations(answer).filter((c) => c.quote);
  // Every quote located first: a claim's figures may be stated by a sibling citation's passage,
  // which counts only once that sibling is checked (Codex on #212).
  const checks = await Promise.all(quoted.map((c) => checkCitation(path, totalPages, c)));
  for (let i = 0; i < quoted.length; i += 1) {
    const c = quoted[i]!;
    const located = checks[i]!;
    if (located.status === "outOfRange") {
      out.push({ raw: c.raw, why: "page out of range" });
      continue;
    }
    if (located.status === "unlocated") {
      out.push({ raw: c.raw, why: "not on the page" });
      continue;
    }
    const claim = claimBefore(answer, c.index);
    // The claim's other citations, as the chips read them: the same words on another page count (Codex on #212).
    const siblings = coCitationsBefore(answer, c.index);
    const read = withClaim(located, claim, c.quote, path, siblings);
    if (read?.status === "mismatch") out.push({ raw: c.raw, why: "figures not in the passage", unstated: read.unstated });
  }
  return out;
}

/** The note the run receives: which citations, and why — data the model acts on, briefly. */
export function citationCheckMessage(problems: readonly CitationProblem[]): string {
  const lines = problems.map((p) =>
    p.why === "figures not in the passage" && p.unstated?.length
      ? `- ${p.raw}: the passage does not state ${p.unstated.join(", ")}`
      : `- ${p.raw}: ${p.why}`,
  );
  return (
    "Citation check — these quotes in your answer do not hold against the document:\n" +
    `${lines.join("\n")}\n` +
    "Read the pages, then give the corrected statements with exact quotes. Be brief; do not repeat the rest of the answer."
  );
}
