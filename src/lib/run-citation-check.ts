import {
  extractCitations,
  extractMalformedCitations,
  hasNotInDocumentMark,
  notInDocumentRe,
  quoteTooLong,
} from "./citations";
import { checkCitation, withClaim } from "./citation-check";
import { claimBefore, coCitationsBefore } from "./answer-tables";

export {
  CITATION_CHECK_ID,
  CITATION_MISSING_ID,
  CITATION_UNREAD_ID,
  isCitationCheckMessage,
  isMissingCitationCheckMessage,
  applyCitationFixes,
  fixCitations,
  withoutFixLines,
  replaceSentence,
  type CitationFixOutcome,
} from "./citation-fixes";

/**
 * Citations checked inside the run that wrote them (v33/41.0).
 *
 * Every quote in an answer is located on the page it cites — deterministic, no
 * second model, no word lists. Until v33 a quote that was not there was shown
 * to the reader as a red chip and told to the model on the *next* question.
 * Now, when an answer ends with quotes that are not on their pages, malformed
 * range markers (`〔p5-10 "…"〕`), a figure/negation its quote does not support,
 * or a substantive factual answer with zero citations at all, the run gets one
 * more step to fix them itself.
 */
export interface CitationProblem {
  raw: string;
  /** Which of the answer's identical citations this is (1-based), when it has twins: one may hold and another not. */
  occurrence?: number;
  why:
    | "not on the page"
    | "page out of range"
    | "figures not in the passage"
    | "quote too long to check"
    | "page range too wide or malformed";
  unstated?: string[];
}

/**
 * Answers that explicitly state the document does not contain the answer: no
 * citation expected. The FALLBACK since v44 — the model marks such a sentence
 * with `〔—〕` itself (`NOT_IN_DOCUMENT_MARK`), in any language; this English
 * and Chinese pattern only catches a model that did not.
 */
const REFUSAL_ANSWER_RE =
  /(?:does\s+not\s+(?:mention|state|specify|contain|include|address|provide|discuss)|not\s+(?:mentioned|stated|specified|found|included|addressed|provided|present)\s+in\s+(?:the\s+)?(?:document|text|pdf|contract|file)|no\s+(?:mention|information|record|provision|clause)\s+(?:of|about|regarding|in\s+the)|cannot\s+be\s+found\s+in\s+the\s+document|文中未提及|文档(?:中)?未(?:提及|说明|规定|包含|列出|记载)|没有(?:提及|提到|说明|规定|包含|找到)|未在(?:文档|合同|原文)中(?:提及|出现|找到|规定)|并未(?:提及|提到|规定|说明))/i;

/** A row or an item with something in it, not a table's head or the name of a section. */
const isListed = (line: string) =>
  /^\s*(?:\||[-*•]\s|\d+[.)]\s)/.test(line) && (line.trim().length >= 60 || (line.match(/\p{Script=Han}/gu)?.length ?? 0) >= 16);

/** Whether the answer says, in words, that the document does not have it. */
export function saysNotInDocument(answer: string): boolean {
  return REFUSAL_ANSWER_RE.test(answer);
}

/**
 * Whether `answer` is a substantive factual answer that omitted inline citations
 * altogether, or left >=60% (and at least 2) of its substantive factual sentences
 * completely uncited (Option A, 41.0/42.0). Refusals and short replies do not trigger.
 *
 * An answer the model marked `〔—〕` is a refusal by its own declaration (v44),
 * in whatever language it was written; the regex is only the fallback for a
 * model that did not mark it.
 */
export function isUncitedFactualAnswer(answer: string): boolean {
  const trimmed = answer.trim();
  const minChars = /\p{Script=Han}/u.test(trimmed) ? 24 : 50;
  if (trimmed.length < minChars) return false;
  if (extractMalformedCitations(trimmed).length > 0) return false;
  // An answer that says in words the document has nothing is a refusal. One that states figures
  // and adds "the exact breakdown is not provided" is not (50.0): it went out with no citation at all.
  if (!hasNotInDocumentMark(trimmed) && REFUSAL_ANSWER_RE.test(trimmed)) {
    const said = trimmed.split(/[。！？!?\n]+|(?<!\d)\.(?!\d)(?=\s|$)/);
    const stated = said.filter((s) => s.trim().length >= 12 && !REFUSAL_ANSWER_RE.test(s) && /\d/.test(s.replace(/\b(?:pages?|sections?|chapters?|p\.?)\s*\d+|第\s*\d+\s*[页章节条]/gi, "")));
    // Nor is a table or list of what it does say, whatever the first sentence was.
    const listed = trimmed.split("\n").filter((l) => isListed(l) && !REFUSAL_ANSWER_RE.test(l)).length;
    if (listed < 3 && (REFUSAL_ANSWER_RE.test(said[0]!) || stated.length < 2)) return false;
  }
  // v43: a citation's quote is the page's words, and its `. ` or `。` ends no
  // sentence of the answer. Each 〔…〕 is masked to one marker before the answer
  // is split, so a fully cited answer whose quotes hold sentence ends is not
  // read as cited fragments followed by "uncited" ones.
  const CITE_MARK = "⁣CITED⁣";
  const ABSENT_MARK = "⁣ABSENT⁣";
  const masked = trimmed.replace(notInDocumentRe(), ABSENT_MARK).replace(/〔[^〔〕]*〕/g, CITE_MARK);
  const isCited = (s: string) => s.includes(CITE_MARK) || extractCitations(s).length > 0;
  const sentences = masked
    .split(/[。！？!?\n]+|(?<!\d)\.(?!\d)(?=\s|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && !/^#{1,6}\s/.test(s) && !/^\|?\s*[-:]+\s*\|/.test(s))
    .filter((s) => !s.includes(ABSENT_MARK));
  const cites = extractCitations(trimmed);
  if (cites.length === 0) {
    if (sentences.length >= 2) return true;
    return hasNotInDocumentMark(trimmed) ? /\d/.test(sentences.join(" ")) : /\d/.test(trimmed);
  }
  // Mixed-answer coverage guard (42.0): 1 cited sentence cannot shield 4+ uncited factual claims.
  if (sentences.length < 3) return false;
  const uncited = sentences.filter((s) => !isCited(s) && !REFUSAL_ANSWER_RE.test(s));
  return uncited.length >= 2 && uncited.length / sentences.length >= 0.6;
}

/** The note the run receives when a factual answer omits required inline citations (41.0/42.0). */
export function missingCitationsMessage(): string {
  return (
    "Citation check — factual claims in your answer are missing inline 〔pN \"exact quote\"〕 citations.\n" +
    "Rewrite your answer in the same language as the reader's question, citing every factual claim right after it as 〔pN \"exact words from page N\"〕 (one exact page number or adjacent pair like p5-6, with a short verbatim quote from the document). " +
    "Where the document does not contain something, say so and end that sentence with 〔—〕."
  );
}

/** The citations in `answer` that do not hold, read against the document at `path`. */
export async function citationProblems(path: string, totalPages: number, answer: string): Promise<CitationProblem[]> {
  const out: CitationProblem[] = [];
  const malformed = extractMalformedCitations(answer);
  const malformedCounts = new Map<string, number>();
  for (const m of malformed) {
    const total = malformed.filter((x) => x.raw === m.raw).length;
    const seen = (malformedCounts.get(m.raw) ?? 0) + 1;
    malformedCounts.set(m.raw, seen);
    out.push({
      raw: m.raw,
      ...(total > 1 ? { occurrence: seen } : {}),
      why: "page range too wide or malformed",
    });
  }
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
    if (c.quote && quoteTooLong(c.quote)) {
      out.push({ raw: c.raw, ...nth, why: "quote too long to check" });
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
