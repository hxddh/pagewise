import {
  extractCitations,
  extractMalformedCitations,
  hasNotInDocumentMark,
  notInDocumentRe,
  quoteTooLong,
} from "./citations";
import { checkCitation, comparedText, withClaim } from "./citation-check";
import { claimBefore, coCitationsBefore } from "./answer-tables";
import { isFramingSentence } from "./answer-sentences";
import { applyCitationMoves } from "./answer-markdown";
import { quoteLines, type CitationMove } from "./citation-fixes";
import { docCache } from "./doc-cache";
import { excerptAround } from "./passage-excerpt";
import { quotedData } from "./prompt-fence";
import { bearsOut, wordsApart } from "./quote-support";
import { foldTerm, tokenize } from "./ranked-search";
import { needsSum, type Compared } from "./second-reading-prompt";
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
  answerParts,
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
 * Answers that say in words that the document does not have it: no citation expected. The FALLBACK since v44 — the
 * model marks such a sentence with `〔—〕` itself, in any language; these English and Chinese patterns only catch a model
 * that did not. Of the document, or of looking in it (61.0): "the Supplier does not provide insurance" and "has no
 * liability" are what it says.
 */
const DOC = String.raw`(?:document|text|pdf|contract|agreement|file|paper|report|licen[cs]e|article|policy|manual|section|clause|pages?)`;
const PART = String.raw`(?:mention|information|record|provision|clause|section|reference|statement|details?|description|indication)s?`;
const DOC_ZH = "(?:文档|合同|协议|文件|条款|文中|文本|原文|本文|全文|论文|报告)";
const PART_ZH = "(?:条款|约定|规定|内容|信息|说明|记载|描述|表述)";
const REFUSAL_ANSWER_RE = new RegExp(
  [
    String.raw`(?:does\s+not|doesn['’]t|do\s+not)\s+(?:\w+ly\s+)?(?:mention|state|specify|address|discuss|define|say)`,
    String.raw`\b(?:${DOC}|author|information)\b(?:[^.\n]|\.(?=\S)){0,160}(?:does\s+not|doesn['’]t|do\s+not)\s+(?:\w+ly\s+)?(?:contain|include|provide|name)\b`,
    String.raw`(?:does\s+not|doesn['’]t|do\s+not)\s+(?:contain|include|provide|give)\s+(?:\w+\s+){0,2}${PART}\b`,
    String.raw`(?:not|n['’]t)\s+(?:mentioned|stated|specified|found|included|addressed|provided|present|given|named|described)\s+(?:anywhere\s+)?in\s+(?:the\s+|this\s+)?${DOC}`,
    String.raw`(?:\bno|n['’]t\s+any|\bnot\s+any)\s+(?:\w+\s+)?${PART}\s+(?:of|on|about|regarding|covering|that|in\s+the)\b`,
    String.raw`cannot\s+be\s+found\s+in\s+the\s+document`,
    String.raw`\b(?:I|we)\b(?:\s+\w+)?\s*(?:could|can|did|was|were|am|are)?\s*(?:not|n['’]t|unable\s+to)\s+(?:\w+ly\s+)?(?:able\s+to\s+)?(?:find|locate)|\b(?:I|we)(?:['’]ve|\s+have)?\s+found\s+(?:no|nothing)\b`,
    String.raw`\b(?:is|are|remains?)\s+silent\s+(?:on|about|as\s+to|regarding)\b|\bnothing\s+in\s+(?:the|this)\s+${DOC}\b|\b${DOC}\s+never\s+(?:says?|states?|mentions?|names?|specif\w+)`,
    String.raw`(?:^|[.!?\n]\s*)No\s[^.\n]{2,60}\s(?:is|are|was|were)\s+(?:named|stated|specified|mentioned|defined|indicated|set\s+out)\b`,
    "文中未提及",
    "未在(?:文档|合同|原文)中(?:提及|出现|找到|规定)",
    // 58.0: 约定 is what a contract does. With 的 after it, it names a matter and denies nothing.
    "(?:没有|(?:文档|合同|协议|文件|条款)(?:中)?(?:并)?未|并未|未作|未做)(?:出|任何|明确|具体|直接|单独|专门|另行){0,2}(?:提及|提到|说明|规定|约定|载明|涉及|包含|列出|找到|记载)(?!的)",
    `没有(?:任何)?(?:相关的?|(?:关于|有关|涉及)[^。，；\\n]{1,24})${PART_ZH}`,
    `${DOC_ZH}[中里内]?[^。，；\\n]{0,8}(?:没有?|未)(?:写|说|提|讲)(?!的)|${DOC_ZH}[^。；\\n]{0,10}(?:沉默|只字未提)`,
    `(?:${DOC_ZH}|我)[^。，；\\n]{0,10}(?:[找查]不到|未能?[找查]到|没能?[找查]到)|(?:[找查]不到|未[找查]到|未见)[^。，；\\n]{0,16}${PART_ZH}`,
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
    // Written after the full stop, it is that sentence's (61.0): "No court is named. 〔—〕"
    .replace(/([。！？!?.])[ \t]*⁣/g, "⁣$1")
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
  return uncitedSentences(answer).length > 0;
}

/** The sentences such an answer is to have quotes for (59.0), as it writes them; none for an answer that needs none. */
export function uncitedSentences(answer: string): string[] {
  const trimmed = answer.trim();
  const minChars = /\p{Script=Han}/u.test(trimmed) ? 24 : 50;
  if (trimmed.length < minChars || extractMalformedCitations(trimmed).length > 0) return [];
  // An answer that says in words the document has nothing is a refusal. One that states figures
  // and adds "the exact breakdown is not provided" is not (50.0): it went out with no citation at all.
  if (!hasNotInDocumentMark(trimmed) && REFUSAL_ANSWER_RE.test(trimmed)) {
    const said = trimmed.split(SENTENCE_BREAK);
    const stated = said.filter((s) => s.trim().length >= 12 && !REFUSAL_ANSWER_RE.test(s) && /\d/.test(s.replace(/\b(?:pages?|sections?|chapters?|p\.?)\s*\d+|第\s*\d+\s*[页章节条]/gi, "")));
    // Nor is a table or list of what it does say, whatever the first sentence was.
    const listed = trimmed.split("\n").filter((l) => isListed(l) && !REFUSAL_ANSWER_RE.test(l)).length;
    if (listed < 3 && (REFUSAL_ANSWER_RE.test(said[0]!) || stated.length < 2)) return [];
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
  const uncited = sentences.filter((s) => !isCited(s) && !REFUSAL_ANSWER_RE.test(s));
  if (extractCitations(trimmed).length === 0) {
    const states = /\d/.test(hasNotInDocumentMark(trimmed) ? sentences.join(" ") : trimmed);
    return sentences.length >= 2 || states ? (uncited.length > 0 ? uncited : sentences.length > 0 ? sentences : [trimmed.split("\n")[0]!]) : [];
  }
  // Mixed-answer coverage guard (42.0): 1 cited sentence cannot shield 4+ uncited factual claims.
  return sentences.length >= 3 && uncited.length >= 2 && uncited.length / sentences.length >= 0.6 ? uncited : [];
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

/** As many quotes unlike their sentences as an answer waits to hear about. */
const MAX_UNLIKE = 3;

/** As many sentences as one note asks quotes for, and as much of each as tells it from the others. */
const MAX_ASKED = 12;
const MAX_SHOWN = 100;

/**
 * The note the run receives when a factual answer omits its citations (41.0/42.0). It asks for the quotes and nothing
 * else (59.0): asked to write the answer again, a model wrote another one, and a right sentence went for a worse.
 */
export function missingCitationsMessage(sentences: readonly string[]): string {
  return (
    "Citation check — these sentences of your answer cite nothing:\n" +
    `${sentences.slice(0, MAX_ASKED).map((s, i) => `${i + 1}. ${s.slice(0, MAX_SHOWN)}`).join("\n")}\n` +
    "Do not write the answer again. Reply with one line for each and nothing else: its number, then →, then 〔pN \"exact words from page N\"〕 that say what the sentence says. " +
    "Read the pages first when you have not. Leave nothing after → where the document does not say it."
  );
}

/**
 * The lines that answer such a note, each with only the quotes that bear its sentence out (59.0): on their page, saying
 * what it says (`quote-support.ts`), and against nothing in it, with no figure of its own they leave open. None, and the
 * sentence stays without. Checked by the rules, and across scripts by the quick model too.
 */
export async function quotesThatHold(path: string, totalPages: number, sentences: readonly string[], reply: string): Promise<CitationMove[] | null> {
  const lines = quoteLines(reply, sentences);
  if (!lines) return null;
  const { citationMoves } = await import("./citation-moves");
  const pageText = (pages: readonly number[]) => docCache.getPages(path).filter((p) => pages.includes(p.page)).map((p) => p.text).join("\n");
  return Promise.all(lines.map(async ({ line, n, marks }) => {
    const claim = sentences[n - 1]!.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "");
    const written = `${claim} ${marks}`;
    const said = applyCitationMoves(written, await citationMoves(path, totalPages, written).catch(() => []));
    const held = await Promise.all(extractCitations(said).map(async (c) => {
      if (!c.quote || quoteTooLong(c.quote)) return [];
      const read = withClaim(await checkCitation(path, totalPages, c), claim, c.quote, path, coCitationsBefore(said, c.index));
      const bears = read?.status === "located" && !read.unsettled?.length && bearsOut(claim, c.quote, pageText(c.pages));
      if (!bears || !wordsApart(claim, c.quote)) return bears ? [c.raw] : [];
      // A quote in another script (62.0): one about anything else would do by the rules. Without a model the sentence stays as it is, with none.
      const { supported } = await import("./second-reading");
      return (await supported([{ claim, passage: read.passage?.trim() || c.quote }]))[0] ? [c.raw] : [];
    }));
    return { raw: line, fixed: held.flat().length > 0 ? `${n} → ${held.flat().join(" ")}` : "", page: 0 };
  }));
}

/**
 * The citations in `answer` that do not hold, read against the document at `path`. A sentence marked for its wording
 * alone is one only once the quick model says so too (57.0): without a model, or with no verdict from it, the reader
 * is shown the mark and the answer stays as it is.
 */
export async function citationProblems(path: string, totalPages: number, answer: string, signal?: AbortSignal): Promise<CitationProblem[]> {
  const out: CitationProblem[] = [];
  const unsure = new Map<CitationProblem, Compared | null>();
  /** Quotes that are on their page and share next to nothing with their sentence (62.0): wrong only if the quick model finds so too. */
  const unlike: { problem: CitationProblem; item: Compared }[] = [];
  const pageText = (pages: readonly number[]) => docCache.getPages(path).filter((p) => pages.includes(p.page)).map((p) => p.text).join("\n");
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
    if (read?.status === "located" && c.quote && unlike.length < MAX_UNLIKE && !isFramingSentence(claim)) {
      const passage = comparedText(located, claim, path, siblings);
      // One of the sentence's quotes bears it out, or the lines around this one do. Of a figure worked out from them the model
      // says "unsaid": both right ones it turned down were such.
      const borne = passage === null || needsSum(claim, passage) || wordsApart(claim, passage) || [c, ...siblings].some((x) => x.quote && bearsOut(claim, x.quote, pageText(x.pages))) || bearsOut(claim, passage);
      if (!borne) unlike.push({ problem: { raw: c.raw, ...nth, why: "disagrees with the passage", unstated: [], passage: excerptAround(passage, c.quote, []) }, item: { claim, passage } });
    }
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
  if (unsure.size + unlike.length === 0) return out;
  const asked = [...unsure].flatMap(([problem, item]) => (item ? [{ problem, item }] : []));
  const confirmed = new Set<CitationProblem>();
  const { contradictionsConfirmed, supported } = await import("./second-reading");
  const [said, borne] = await Promise.all([contradictionsConfirmed(asked.map((a) => a.item), signal), supported(unlike.map((u) => u.item), signal)]);
  asked.forEach((a, i) => said[i] && confirmed.add(a.problem));
  return [...out.filter((p) => !unsure.has(p) || confirmed.has(p)), ...unlike.flatMap((u, i) => (borne[i] === false ? [u.problem] : []))];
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
