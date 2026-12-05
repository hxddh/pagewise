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
    "Read the pages, then reply with one line per citation and nothing else: the citation exactly as listed above, then →, then the whole sentence as it should read, with exact quotes. Leave nothing after → when the statement cannot be supported."
  );
}

/** One line of a correction: `〔p3 "old"〕 → The sentence as it should read 〔p4 "new"〕.` */
const FIX_LINE = /^\s*(?:[-*•]\s*)?(〔[^〕]*〕)\s*(?:→|->|=>)\s*(.*)$/;

/**
 * Corrections applied where they belong (38.0).
 *
 * Until 38.0 the run's correction was a second block under the answer: the
 * reader met the wrong sentence first and its correction somewhere below. Now
 * the correction step answers one line per citation — the citation as the
 * check listed it, an arrow, the sentence as it should read — and once the run
 * has finished each line replaces the sentence that carried that citation.
 * A line that does not match a citation in the answer stays where it was
 * written, as before; so does anything else the model said.
 */
export function applyCitationFixes<P extends { type: string; text?: string; id?: string }>(parts: readonly P[]): P[] {
  const at = parts.findIndex((p) => p.type === "steering-message" && typeof p.id === "string" && isCitationCheckMessage(p.id));
  if (at < 0) return [...parts];
  const answerIdx = parts.map((p, i) => (i < at && p.type === "text" && p.text ? i : -1)).filter((i) => i >= 0);
  if (answerIdx.length === 0) return [...parts];
  const out = [...parts];
  const emptied = new Set<number>();
  // Sentences already put in by a correction, per answer part: a later line whose
  // citation the earlier one kept must find the next original occurrence, not that.
  const placed = new Map<number, Array<[number, number]>>();
  for (let i = at + 1; i < out.length; i += 1) {
    const part = out[i]!;
    if (part.type !== "text" || !part.text) continue;
    const kept: string[] = [];
    for (const line of part.text.split("\n")) {
      const m = FIX_LINE.exec(line);
      const applied = m && answerIdx.some((j) => {
        const spans = placed.get(j) ?? [];
        const edit = replaceSentenceAt(out[j]!.text!, m[1]!, m[2]!.trim(), spans);
        if (!edit) return false;
        out[j] = { ...out[j]!, text: edit.text };
        const delta = edit.newEnd - edit.oldEnd;
        const moved = spans
          .filter(([a]) => a < edit.start || a >= edit.oldEnd)
          .map(([a, b]): [number, number] => (a >= edit.oldEnd ? [a + delta, b + delta] : [a, b]));
        if (edit.newEnd > edit.start) moved.push([edit.start, edit.newEnd]);
        placed.set(j, moved);
        return true;
      });
      if (!applied) kept.push(line);
    }
    const rest = kept.join("\n").trim();
    // A lead-in with nothing left under it ("Corrected:") goes with the lines it introduced.
    if (rest === part.text.trim()) continue;
    if (!rest || /^[^\n]{0,40}[:：]$/.test(rest)) emptied.add(i);
    else out[i] = { ...part, text: rest };
  }
  return out.filter((_, i) => !emptied.has(i));
}

/** Where a sentence ends: CJK and Latin full stops, a table cell's bar, a line break. */
const SENTENCE_END = /[。！？!?]|\.(?=\s|〔)|\||\n/g;

/** `text` with the sentence that carries `raw` replaced by `sentence` (removed when empty); unchanged when `raw` is not there. */
export function replaceSentence(text: string, raw: string, sentence: string): string {
  return replaceSentenceAt(text, raw, sentence, [])?.text ?? text;
}

interface SentenceEdit {
  text: string;
  /** Where the edit begins, and where it ended before and ends now. */
  start: number;
  oldEnd: number;
  newEnd: number;
}

function replaceSentenceAt(text: string, raw: string, sentence: string, skip: ReadonlyArray<[number, number]>): SentenceEdit | null {
  let at = text.indexOf(raw);
  while (at >= 0 && skip.some(([a, b]) => at >= a && at < b)) at = text.indexOf(raw, at + 1);
  if (at < 0) return null;
  // A citation placed after its sentence's stop (`费用为500元。〔p3 "费用"〕`) belongs to
  // that sentence: look for the boundary before the stop, not at it.
  // Boundaries are looked for outside citation markers: a quoted "Annual fee. Tax included."
  // is not where the sentence ends. Same length, so offsets carry over to `text`.
  const scan = text.replace(/〔[^〕]*〕/g, (m) => `〔${"_".repeat(m.length - 2)}〕`);
  const head = scan.slice(0, at).replace(/[。！？!?.]\s*$/, "");
  const afterStop = head.length < at;
  let start = 0;
  for (const m of head.matchAll(SENTENCE_END)) start = m.index! + m[0].length;
  // The previous sentence's own citations, written after its stop (`years.〔p2 "…"〕 The fee`), stay with it.
  start += /^(?:[ \t]*〔[^〕]*〕)*/.exec(scan.slice(start, at))![0].length;
  let end = at + raw.length;
  if (!afterStop) {
    // The rest of the sentence, through its stop; a table cell or a line ends it without one.
    const rest = scan.slice(end);
    const stop = /[。！？!?；;]|\.(?=\s|$|〔)|\||\n/.exec(rest);
    if (!stop) end += rest.length;
    else if (stop[0] === "|" || stop[0] === "\n") end += rest.slice(0, stop.index).replace(/[ \t]+$/, "").length;
    else end += stop.index + 1;
  }
  // Further citations that close the sentence with this one.
  end += /^(?:[ \t]*〔[^〕]*〕)*/.exec(text.slice(end))![0].length;
  const lead = text.slice(start, at).match(/^\s*/)![0];
  const before = text.slice(0, start) + lead;
  const after = text.slice(end);
  if (!sentence) {
    const b = before.replace(/[ \t]+$/, "");
    const a = after.replace(/^[ \t]+/, "");
    const sep = b && a && !b.endsWith("\n") && !a.startsWith("\n") ? " " : "";
    return { text: b + sep + a, start: b.length, oldEnd: end, newEnd: b.length + sep.length };
  }
  // A space between Latin sentences; none after CJK, whose sentences run on.
  const gap = after && !/^[\s|]/.test(after) && !/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]$/.test(sentence) ? " " : "";
  return { text: before + sentence + gap + after, start: before.length, oldEnd: end, newEnd: before.length + sentence.length + gap.length };
}
