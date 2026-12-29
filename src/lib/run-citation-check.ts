import {
  extractCitations,
  extractMalformedCitations,
  hasNotInDocumentMark,
  notInDocumentRe,
  quoteTooLong,
} from "./citations";
import { checkCitation, comparedText, withClaim } from "./citation-check";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { excerptAround } from "./passage-excerpt";
import { quotedData } from "./prompt-fence";
import { foldTerm, tokenize } from "./ranked-search";
import type { Compared } from "./second-reading-prompt";
import { claimedWords } from "./trust-text";

export {
  CITATION_CHECK_ID,
  CITATION_MISSING_ID,
  CITATION_UNREAD_ID,
  isAppNote,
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
    | "disagrees with the passage"
    | "quote too long to check"
    | "page range too wide or malformed";
  unstated?: string[];
  /** What the passage says, for the note: the model corrects by the page's words, not by the check's (57.0). */
  passage?: string;
}

/**
 * Answers that explicitly state the document does not contain the answer: no
 * citation expected. The FALLBACK since v44 — the model marks such a sentence
 * with `〔—〕` itself (`NOT_IN_DOCUMENT_MARK`), in any language; this English
 * and Chinese pattern only catches a model that did not.
 */
const REFUSAL_ANSWER_RE = new RegExp(
  [
    String.raw`(?:does\s+not|doesn['’]t|do\s+not)\s+(?:\w+ly\s+)?(?:mention|state|specify|contain|include|address|provide|discuss|define|say)`,
    String.raw`not\s+(?:mentioned|stated|specified|found|included|addressed|provided|present)\s+in\s+(?:the\s+)?(?:document|text|pdf|contract|file)`,
    String.raw`no\s+(?:mention|information|record|provision|clause)\s+(?:of|about|regarding|in\s+the)`,
    String.raw`cannot\s+be\s+found\s+in\s+the\s+document`,
    "文中未提及",
    "未在(?:文档|合同|原文)中(?:提及|出现|找到|规定)",
    // 58.0: 约定 is what a contract does. With 的 after it, it names a matter and denies nothing.
    "(?:没有|(?:文档|合同|协议|文件|条款)(?:中)?(?:并)?未|并未|未作|未做)(?:出|任何|明确|具体|直接|单独|专门|另行){0,2}(?:提及|提到|说明|规定|约定|载明|涉及|包含|列出|找到|记载)(?!的)",
  ].join("|"),
  "i",
);

/** A row or an item with something in it, not a table's head or the name of a section. */
const isListed = (line: string) =>
  /^\s*(?:\||[-*•]\s|\d+[.)]\s)/.test(line) && (line.trim().length >= 60 || (line.match(/\p{Script=Han}/gu)?.length ?? 0) >= 16);

/** Whether the answer says, in words, that the document does not have it. */
export function saysNotInDocument(answer: string): boolean {
  return REFUSAL_ANSWER_RE.test(answer);
}

/** A sentence of an answer ends here; a citation's own stops are masked first. */
const SENTENCE_BREAK = /[。！？!?\n]+|(?<!\d)\.(?!\d)(?=\s|$)/;

/** The answer's sentences that say the document does not have something, and cite nothing of it (58.0). */
export function absencesIn(answer: string): string[] {
  return answer
    .replace(notInDocumentRe(), "⁣")
    .replace(/〔[^〔〕]*〕/g, "〔〕")
    .split(SENTENCE_BREAK)
    .map((s) => s.trim())
    .filter((s) => !s.includes("〔") && !s.startsWith("|") && s.length > 1 && (s.includes("⁣") || REFUSAL_ANSWER_RE.test(s)))
    .map((s) => s.replaceAll("⁣", "").trim())
    .filter(Boolean);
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
    const said = trimmed.split(SENTENCE_BREAK);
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
  // A row is one claim, however its cells are written, and its head is none (58.0).
  const lines = masked.split("\n");
  const rows = lines.filter((l, i) => /^\s*\|/.test(l) && !/^[\s|:-]+$/.test(l) && !/^[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] ?? ""));
  // What is said in one breath with "the document does not have it" is that again, unless it states a figure (58.0).
  const prose = lines.flatMap((l) => {
    if (/^\s*\|/.test(l)) return [];
    const parts = l.split(SENTENCE_BREAK);
    return l.includes(ABSENT_MARK) ? parts.filter((s) => /\d/.test(s)) : parts;
  });
  const isCited = (s: string) => s.includes(CITE_MARK) || extractCitations(s).length > 0;
  const sentences = [...prose, ...rows]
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

/** The whole message is a greeting, thanks, or a question about the assistant itself. */
const PLEASANTRY_RE =
  /^\s*(?:hi|hello|hey|thanks?(?: you)?(?: (?:so|very) much)?|ok(?:ay)?|great|bye|good (?:morning|afternoon|evening)|who are you|what can you (?:do|help (?:me )?with)|你好|您好|嗨|谢谢(?:你|您)?|多谢|好的|再见|早上好|晚上好|你是谁|你能(?:做|帮我做)(?:什么|些什么))\s*[!！.。?？~～]*\s*$/i;

/**
 * Whether an uncited answer is not about the document at all (51.0): a greeting, or a question of
 * general knowledge. Asking those for citations cost a second model call, and a good answer about
 * something else came back as "the document does not say". Every sign must agree: no page was read
 * for it, the document has none of the question's words, and few of the answer's or its figures.
 * A question in another script than the document's cannot be told this way, and is never general.
 */
export function isGeneralAnswer(question: string, answer: string, pages: readonly { text?: string }[]): boolean {
  if (PLEASANTRY_RE.test(question)) return true;
  const text = foldTerm(pages.map((p) => p.text ?? "").join("\n"));
  const isHan = (s: string) => /\p{Script=Han}/u.test(s);
  if (!text.trim() || isHan(question) !== isHan(text)) return false;
  const has = (term: string) => {
    for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
      // A term is a stem: it begins a word of the document, or is a pair of Chinese characters.
      if (isHan(term) || i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1]!)) return true;
    }
    return false;
  };
  const asked = [...new Set(tokenize(question))];
  // "Why?" and "more" name nothing to look for.
  if (asked.length < 2 || asked.some(has)) return false;
  const said = [...new Set(tokenize(answer))].filter((term) => !asked.includes(term));
  const figures = [...new Set(answer.match(/\d[\d.,]*\d|\d/g) ?? [])];
  if (figures.length > 0 && figures.every((f) => text.includes(f))) return false;
  return said.filter(has).length < said.length * 0.55;
}

/** The note the run receives when a factual answer omits required inline citations (41.0/42.0). */
export function missingCitationsMessage(): string {
  return (
    "Citation check — factual claims in your answer are missing inline 〔pN \"exact quote\"〕 citations.\n" +
    "Rewrite your answer in the same language as the reader's question, citing every factual claim right after it as 〔pN \"exact words from page N\"〕 (one exact page number or adjacent pair like p5-6, with a short verbatim quote from the document). " +
    "Where the document does not contain something, say so and end that sentence with 〔—〕."
  );
}

/**
 * The citations in `answer` that do not hold, read against the document at `path`. A sentence marked for its wording
 * alone is one only once the quick model says so too (57.0): without a model, or with no verdict from it, the reader
 * is shown the mark and the answer stays as it is.
 */
export async function citationProblems(path: string, totalPages: number, answer: string, signal?: AbortSignal): Promise<CitationProblem[]> {
  const out: CitationProblem[] = [];
  const unsure = new Map<CitationProblem, Compared | null>();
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
    if (read?.status !== "mismatch") continue;
    const problem: CitationProblem = {
      raw: c.raw,
      ...nth,
      why: "disagrees with the passage",
      unstated: read.unstated,
      ...(read.passage ? { passage: excerptAround(read.passage, c.quote, read.unstated) } : {}),
    };
    out.push(problem);
    if (!read.wordingOnly) continue;
    const passage = comparedText(located, claim, path, siblings);
    unsure.set(problem, passage === null ? null : { claim, passage });
  }
  if (unsure.size === 0) return out;
  const asked = [...unsure].flatMap(([problem, item]) => (item ? [{ problem, item }] : []));
  const confirmed = new Set<CitationProblem>();
  if (asked.length > 0) {
    const { contradictionsConfirmed } = await import("./second-reading");
    const said = await contradictionsConfirmed(asked.map((a) => a.item), signal);
    asked.forEach((a, i) => said[i] && confirmed.add(a.problem));
  }
  return out.filter((p) => !unsure.has(p) || confirmed.has(p));
}

/**
 * The note the run receives: which citations, and why — data the model acts on, briefly. It says what the passage
 * reads (57.0): "the passage does not state may not" was the check's shorthand, and often untrue.
 */
export function citationCheckMessage(problems: readonly CitationProblem[]): string {
  const lines = problems.map((p) => {
    const cite = p.occurrence ? `${p.raw} (occurrence ${p.occurrence})` : p.raw;
    if (p.why !== "disagrees with the passage") return `- ${cite}: ${p.why}`;
    const words = claimedWords(p.unstated);
    const about = p.unstated?.includes("struck-out text")
      ? "the quoted words are struck out on the page"
      : words.length > 0
        ? `check ${words.map((w) => quotedData(w, 80)).join(", ")} in your sentence`
        : "your sentence does not say what the passage does";
    return `- ${cite}: ${about}${p.passage ? `; the passage reads ${quotedData(p.passage, 300)}` : ""}`;
  });
  return (
    "Citation check — these quotes in your answer do not hold against the document:\n" +
    `${lines.join("\n")}\n` +
    "Read the pages, then reply with one line per citation and nothing else: the citation exactly as listed above (with its occurrence when it has one), then →, then the whole sentence as it should read, with exact quotes. Leave nothing after → when the statement cannot be supported."
  );
}
