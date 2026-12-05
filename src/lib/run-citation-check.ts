import { citationRe, extractCitations, isAbbreviationStop } from "./citations";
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
  /** Which of the answer's identical citations this is (1-based), when it has twins: one may hold and another not. */
  occurrence?: number;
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
  const twins = (raw: string) => quoted.filter((q) => q.raw === raw).length;
  for (let i = 0; i < quoted.length; i += 1) {
    const c = quoted[i]!;
    const located = checks[i]!;
    const nth = twins(c.raw) > 1 ? { occurrence: quoted.slice(0, i + 1).filter((q) => q.raw === c.raw).length } : {};
    if (located.status === "outOfRange") {
      out.push({ raw: c.raw, ...nth, why: "page out of range" });
      continue;
    }
    if (located.status === "unlocated") {
      out.push({ raw: c.raw, ...nth, why: "not on the page" });
      continue;
    }
    const claim = claimBefore(answer, c.index);
    // The claim's other citations, as the chips read them: the same words on another page count (Codex on #212).
    const siblings = coCitationsBefore(answer, c.index);
    const read = withClaim(located, claim, c.quote, path, siblings);
    if (read?.status === "mismatch") out.push({ raw: c.raw, ...nth, why: "figures not in the passage", unstated: read.unstated });
  }
  return out;
}

/** The note the run receives: which citations, and why — data the model acts on, briefly. */
export function citationCheckMessage(problems: readonly CitationProblem[]): string {
  const lines = problems.map((p) => {
    const cite = p.occurrence ? `${p.raw} (occurrence ${p.occurrence})` : p.raw;
    return p.why === "figures not in the passage" && p.unstated?.length
      ? `- ${cite}: the passage does not state ${p.unstated.join(", ")}`
      : `- ${cite}: ${p.why}`;
  });
  return (
    "Citation check — these quotes in your answer do not hold against the document:\n" +
    `${lines.join("\n")}\n` +
    "Read the pages, then reply with one line per citation and nothing else: the citation exactly as listed above (with its occurrence when it has one), then →, then the whole sentence as it should read, with exact quotes. Leave nothing after → when the statement cannot be supported."
  );
}

/** One line of a correction: `〔p3 "old"〕 → The sentence as it should read 〔p4 "new"〕.` */
/** A whole citation marker, inner `〔2024〕` included — the grammar `citations.ts` reads answers with. */
const MARKER = citationRe().source.replace("〔(", "〔(?:");
const FIX_LINE = new RegExp(`^\\s*(?:(?:[-*•]|\\d+[.)])\\s*)?(${MARKER})(?:\\s*\\(occurrence (\\d+)\\))?\\s*(?:→|->|=>)\\s*(.*)$`);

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
  return fixCitations(parts).parts;
}

export interface CitationFixOutcome<P> {
  parts: P[];
  /** Correction lines placed on their sentences. */
  applied: number;
}

/**
 * `applyCitationFixes` with what it did (39.0), for a run that finished or was
 * stopped (`finished: false`: a last line still being written is dropped, not
 * applied half-written). When removing the unsupported sentences would take
 * away more than half of the answer, they are kept instead — with the check's
 * failed marks on them — rather than leaving the reader a gutted reply.
 */
export function fixCitations<P extends { type: string; text?: string; id?: string }>(
  parts: readonly P[],
  opts: { finished?: boolean } = {},
): CitationFixOutcome<P> {
  const first = fixCitationsWith(parts, opts.finished ?? true, true);
  return first.deleted * 2 > first.answerChars ? fixCitationsWith(parts, opts.finished ?? true, false) : first;
}

function fixCitationsWith<P extends { type: string; text?: string; id?: string }>(
  parts: readonly P[],
  finished: boolean,
  allowDelete: boolean,
): CitationFixOutcome<P> & { deleted: number; answerChars: number } {
  const none = { parts: [...parts], applied: 0, deleted: 0, answerChars: 0 };
  const at = parts.findIndex((p) => p.type === "steering-message" && typeof p.id === "string" && isCitationCheckMessage(p.id));
  if (at < 0) return none;
  // The check read the last step's text (the parts after its step-start); occurrences count there.
  const lastText = parts.slice(0, at).map((p) => (p.type === "text" && p.text ? "t" : p.type)).lastIndexOf("t");
  const stepStart = parts.slice(0, Math.max(0, lastText)).map((p) => p.type).lastIndexOf("step-start");
  const answerIdx = parts.map((p, i) => (i > stepStart && i < at && p.type === "text" && p.text ? i : -1)).filter((i) => i >= 0);
  if (answerIdx.length === 0) return none;
  const answerChars = answerIdx.reduce((n, j) => n + parts[j]!.text!.length, 0);
  let applied = 0;
  let deleted = 0;
  // A stopped run's last line may still have been arriving.
  const lastFixPart = parts.map((p, i) => (i > at && p.type === "text" && p.text ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  const out = [...parts];
  const emptied = new Set<number>();
  // Every original occurrence of a citation, in answer order, kept up to date as
  // corrections change lengths; one inside a replaced sentence is gone (null).
  // A correction's own citations are never among them, so a later line cannot land on an earlier fix.
  const sites = new Map<string, Array<{ j: number; pos: number } | null>>();
  const siteList = (raw: string) => {
    let list = sites.get(raw);
    if (!list) {
      list = [];
      for (const j of answerIdx) {
        const text = out[j]!.text!;
        for (let k = text.indexOf(raw); k >= 0; k = text.indexOf(raw, k + raw.length)) list.push({ j, pos: k });
      }
      sites.set(raw, list);
    }
    return list;
  };
  const shift = (j: number, start: number, oldEnd: number, delta: number) => {
    for (const list of sites.values()) {
      list.forEach((site, n) => {
        if (!site || site.j !== j || site.pos < start) return;
        list[n] = site.pos < oldEnd ? null : { j, pos: site.pos + delta };
      });
    }
  };
  // Every list read before the first edit.
  for (const p of out.slice(at + 1)) {
    if (p.type !== "text" || !p.text) continue;
    for (const line of p.text.split("\n")) {
      const m = FIX_LINE.exec(line);
      if (m) siteList(m[1]!);
    }
  }
  for (let i = at + 1; i < out.length; i += 1) {
    const part = out[i]!;
    if (part.type !== "text" || !part.text) continue;
    const kept: string[] = [];
    const lines = part.text.split("\n");
    lines.forEach((line, n) => {
      const m = FIX_LINE.exec(line);
      const unfinished = !finished && i === lastFixPart && n === lines.length - 1;
      let done = false;
      if (unfinished && (m || /^\s*(?:[-*•]|\d+[.)])\s*〔|^\s*〔/.test(line))) {
        done = true; // dropped, not applied or leaked half-written
      } else if (m && !m[3]!.trim() && !allowDelete) {
        done = true; // the sentence stays, its failed mark says why
      } else if (m) {
        const list = siteList(m[1]!);
        const site = m[2] ? list[Number(m[2]) - 1] : list.find(Boolean);
        if (site) {
          const edit = replaceSentenceAt(out[site.j]!.text!, m[1]!, m[3]!.trim(), site.pos);
          if (edit) {
            out[site.j] = { ...out[site.j]!, text: edit.text };
            shift(site.j, edit.start, edit.oldEnd, edit.newEnd - edit.oldEnd);
            applied += 1;
            if (!m[3]!.trim()) deleted += edit.oldEnd - edit.start;
            done = true;
          }
        } else if (list.length > 0 && list.some((s) => s === null)) {
          // A second bad citation in a sentence already replaced by an earlier
          // fix line in this pass: supersede it instead of leaking raw `〔…〕 → …`.
          applied += 1;
          done = true;
        }
      }
      if (!done) kept.push(line);
    });
    const rest = kept.join("\n").trim();
    // A lead-in with nothing left under it ("Corrected:") goes with the lines it introduced.
    if (rest === part.text.trim()) continue;
    if (!rest || /^[^\n]{0,40}[:：]$/.test(rest)) emptied.add(i);
    else out[i] = { ...part, text: rest };
  }
  return { parts: out.filter((_, i) => !emptied.has(i)), applied, deleted, answerChars };
}

/** Text with correction lines taken out: what a live answer shows while its correction streams (39.0/40.0). */
export function withoutFixLines(text: string): string {
  const lines = text
    .split("\n")
    .filter((line) => !FIX_LINE.test(line) && !/^\s*(?:(?:[-*•]|\d+[.)])\s*)?〔[^\n]*$/.test(line));
  const rest = lines.join("\n").trim();
  return /^[^\n]{0,40}[:：]$/.test(rest) ? "" : lines.join("\n");
}

/** Where a sentence ends: CJK and Latin full stops, a table cell's bar, a line break. */
/** What may close a sentence after its stop: emphasis, code, quotes, brackets. */
const CLOSERS = "[*_`\"'”’」』）)\\]]*";
const SENTENCE_END = new RegExp(`[。！？!?]${CLOSERS}|\\.${CLOSERS}(?=\\s|〔)|\\||\\n`, "g");
const TRAILING_STOP = new RegExp(`[。！？!?.]${CLOSERS}\\s*$`);
const NEXT_STOP = new RegExp(`[。！？!?；;]${CLOSERS}|\\.${CLOSERS}(?=\\s|$|〔)|\\||\\n`, "g");
/** A `.` that ends an abbreviation (`Art.`, `e.g.`) does not end the sentence. */
const isStop = (text: string, m: RegExpMatchArray, offset = 0) =>
  !(m[0][0] === "." && isAbbreviationStop(text, offset + m.index!));

/** `text` with the sentence that carries `raw` replaced by `sentence` (removed when empty); unchanged when `raw` is not there. */
export function replaceSentence(text: string, raw: string, sentence: string): string {
  const at = text.indexOf(raw);
  return at < 0 ? text : replaceSentenceAt(text, raw, sentence, at)?.text ?? text;
}

interface SentenceEdit {
  text: string;
  /** Where the edit begins, and where it ended before and ends now. */
  start: number;
  oldEnd: number;
  newEnd: number;
}

/** The sentence carrying the citation `raw` found at `at` (an offset into `text`), replaced or removed. */
function replaceSentenceAt(text: string, raw: string, sentence: string, at: number): SentenceEdit | null {
  if (text.slice(at, at + raw.length) !== raw) return null;
  // A citation placed after its sentence's stop (`费用为500元。〔p3 "费用"〕`) belongs to
  // that sentence: look for the boundary before the stop, not at it.
  // Boundaries are looked for outside citation markers: a quoted "Annual fee. Tax included."
  // is not where the sentence ends. Same length, so offsets carry over to `text`.
  // Masked whole (inner brackets too), so the patterns below can treat a marker as `〔[^〕]*〕`.
  const scan = text.replace(citationRe(), (m) => `〔${"_".repeat(m.length - 2)}〕`);
  // Sibling citations before this one belong to the same group (`$500.〔p3 …〕 〔p4 …〕`).
  const beforeGroup = scan.slice(0, at).replace(/(?:[ \t]*〔[^〕]*〕)*[ \t]*$/, "");
  const trailing = TRAILING_STOP.exec(beforeGroup);
  const head = trailing && isStop(beforeGroup, trailing) ? beforeGroup.slice(0, trailing.index) : beforeGroup;
  const afterStop = head.length < beforeGroup.length;
  let start = 0;
  for (const m of head.matchAll(SENTENCE_END)) if (isStop(scan, m)) start = m.index! + m[0].length;
  // The previous sentence's own citations, written after its stop (`years.〔p2 "…"〕 The fee`), stay with it.
  start += /^(?:[ \t]*〔[^〕]*〕)*/.exec(scan.slice(start, at))![0].length;
  let end = at + raw.length;
  if (!afterStop) {
    // The rest of the sentence, through its stop; a table cell or a line ends it without one.
    const rest = scan.slice(end);
    const stop = [...rest.matchAll(NEXT_STOP)].find((m) => isStop(scan, m, end));
    if (!stop) end += rest.length;
    else if (stop[0] === "|" || stop[0] === "\n") end += rest.slice(0, stop.index).replace(/[ \t]+$/, "").length;
    else end += stop.index + stop[0].length;
  }
  // Further citations that close the sentence with this one.
  end += /^(?:[ \t]*〔[^〕]*〕)*/.exec(scan.slice(end))![0].length;
  const lead = text.slice(start, at).match(/^\s*/)![0];
  const before = text.slice(0, start) + lead;
  const after = text.slice(end);
  if (!sentence) {
    const b = before.replace(/[ \t]+$/, "");
    const a = after.replace(/^[ \t]+/, "");
    const sep = b && a && !b.endsWith("\n") && !a.startsWith("\n") ? " " : "";
    // The spaces trimmed after the sentence went with it: offsets past them shift by them too.
    return { text: b + sep + a, start: b.length, oldEnd: end + (after.length - a.length), newEnd: b.length + sep.length };
  }
  // A space between Latin sentences; none after CJK, whose sentences run on.
  const gap = after && !/^[\s|]/.test(after) && !/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]$/.test(sentence) ? " " : "";
  return { text: before + sentence + gap + after, start: before.length, oldEnd: end, newEnd: before.length + sentence.length + gap.length };
}
