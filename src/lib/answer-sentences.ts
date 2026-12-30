/**
 * An answer's sentences, and the state of the evidence behind each (20.0).
 *
 * The checks the app runs are local, deterministic and free: whether the
 * quoted words are on the page a marker names (`citation-check.ts` +
 * `quote-locate.ts`), and whether the numbers a sentence states are in the
 * passage around the quote (`quantities.ts`). Until 20.0 they ran on the
 * citations, and the line under an answer counted citations — so a
 * two-sentence answer with one verified citation read as though the whole
 * answer had been checked, and a sentence with no marker was counted nowhere
 * and shown nothing.
 *
 * This is the sentence table: the answer split into the units a reader reads —
 * prose sentences, list items, one Markdown table row — each with the markers
 * that stand behind it and the state they put it in. Five states, one per
 * sentence:
 *
 *   - `verified`  — a quoted marker located on its page, and no marker of the
 *                   sentence read at a worse level. "Verified" keeps meaning
 *                   exactly what it meant per citation: the words are on the
 *                   page and the sentence's numbers are in the passage;
 *   - `check`     — a quoted marker found with a number the passage does not
 *                   state, or one the app could not read (a scan OCR may have
 *                   misread, a failed read): look at the page;
 *   - `notFound`  — a quoted marker the named page does not carry, or a page
 *                   past the end;
 *   - `noQuote`   — markers, but none carrying a quote to check: a page to
 *                   turn to, or a quote too short to mean anything
 *                   (`MIN_QUOTE_CHARS`);
 *   - `unchecked` — no marker at all: nothing says where this sentence came
 *                   from. The word for the silence, and the most valuable of
 *                   the five — it is the one no other count could show.
 *
 * Plus `pending`, while a marker's check is still running: the chips are
 * already checking as the stream closes each marker, and this is what lets the
 * line under a live answer show the counts land rather than appear at the end.
 *
 * The worst level among a sentence's markers wins, so the line under an answer
 * can never call a sentence verified while one of its chips shows a failure,
 * and a table row — one sentence here — is only as verified as its
 * least-verified cell (the rule `verifiedSentences` has applied to rows since
 * 15.0, now a consequence of the sentence rather than a special case).
 *
 * A SENTENCE WITH NO MARKER IS NEVER VERIFIED. What the local checks can still
 * say about it is whether the numbers it states are stated in the passages the
 * answer's own located citations rest on — the only text the answer has
 * locally — and that is recorded as `numbersInEvidence`. It is evidence about
 * the numbers, not a check of the sentence: the sentence reads `unchecked`
 * either way, and no verification is invented for it.
 *
 * The markers are the answer's own (`citations.ts`), and what one stands
 * behind is decided by `claimBefore` — the same words the chip, the tally, the
 * CSV and the model feedback read (15.0). The split never cuts inside a
 * marker, a code span, a math span or a table row.
 */
import {
  answerTables,
  claimBefore,
  coCitationsBefore,
  rowClaim,
  type AnswerRow,
  type AnswerTable,
} from "./answer-tables";
import { cachedCitationCheck, withClaim, type CitationStatus } from "./citation-check";
import {
  citationRe,
  extractCitations,
  hasNotInDocumentMark,
  isAbbreviationStop,
  sentenceBefore,
  sentenceEndRe,
  type Citation,
} from "./citations";
import { markdownToPlainText } from "./markdown-text";
import { quantities, statedIn, type Quantity } from "./quantities";
import { readingOf } from "./second-reading-store";
import { citationLevel, type TrustLevel } from "./trust-level";

/** The state of one sentence. `pending` is the transient sixth: its check is running. */
export type SentenceState = "verified" | "check" | "notFound" | "noQuote" | "unchecked" | "pending";

/** The five settled states, in the order the line under an answer shows them. */
export const SENTENCE_STATES: readonly SentenceState[] = [
  "verified",
  "check",
  "notFound",
  "noQuote",
  "unchecked",
];

/** The two that ask something of the reader, and so are said beside the answer (48.0). */
export const ATTENTION_STATES: readonly SentenceState[] = ["check", "notFound"];

/** What put a sentence in its state: a citation's status, or no marker at all. */
export type SentenceReason = CitationStatus | "pending" | "noMarker";

export interface AnswerSentence {
  /** The sentence's words: Markdown decoration and citation markers removed. */
  text: string;
  /** The sentence's offsets in the answer's Markdown. */
  start: number;
  end: number;
  /** The markers that stand behind this sentence, in the order they appear. */
  citations: Citation[];
  /** The table row this sentence is, when it is one — in a table, the row is the claim. */
  row?: { table: AnswerTable; row: AnswerRow };
}

export interface SentenceRow {
  sentence: AnswerSentence;
  state: SentenceState;
  /** The marker status that decided the state; `noMarker` when the sentence has none. */
  reason: SentenceReason;
  /**
   * For a `mismatch`: the numbers the sentence states that the passage around
   * its quote does not, as written. What the chip's title and the margin
   * column's card name when they say "found, but a number differs".
   */
  unstated?: string[];
  /**
   * The words the deciding marker stands behind, when other markers share the
   * sentence (53.0): what the answer underlines and the margin's card shows.
   */
  clause?: string;
  /**
   * For a sentence with no marker: whether every number it states is stated in
   * the text the answer's located citations rest on. Always false otherwise.
   */
  numbersInEvidence: boolean;
}

interface Line {
  start: number;
  end: number;
}

function linesOf(markdown: string): Line[] {
  const out: Line[] = [];
  let offset = 0;
  for (const text of markdown.split("\n")) {
    out.push({ start: offset, end: offset + text.length });
    offset += text.length + 1;
  }
  return out;
}

/** One span of the answer that becomes at most one sentence. */
interface Unit {
  start: number;
  end: number;
  row?: { table: AnswerTable; row: AnswerRow };
}

/**
 * The spans of one line that must not be split: citation markers, inline code
 * spans and inline math. A quote can carry a full stop of its own, and a code
 * span is one token however it is punctuated.
 *
 * Inline math is `$x$`, not `$ 5` or `5 $`: a currency amount would otherwise
 * pair with the next one and swallow the sentences between them.
 */
function protectedSpans(markdown: string, line: Line): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = line.start;
  while (i < line.end) {
    const ch = markdown[i]!;
    if (ch === "〔") {
      // Depth-track so nested statutory brackets (`财税〔2024〕3号`) inside a citation
      // quote stay inside one protected span (41.0).
      let depth = 1;
      let j = i + 1;
      while (j < line.end && depth > 0) {
        if (markdown[j] === "〔") depth += 1;
        else if (markdown[j] === "〕") depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        out.push([i, j]);
        i = j;
        continue;
      }
    } else if (ch === "`") {
      const at = markdown.indexOf("`", i + 1);
      if (at >= 0 && at < line.end) {
        out.push([i, at + 1]);
        i = at + 1;
        continue;
      }
    } else if (ch === "$") {
      // A `$` followed immediately by a digit (`$500`, `($1,000)`) is almost always
      // currency, not inline LaTeX math; never pair it across sentence punctuation (41.0).
      const at = markdown.indexOf("$", i + 1);
      const startsCurrency = /\d/.test(markdown[i + 1] ?? "");
      const closesCurrency = /\d/.test(markdown[at + 1] ?? "");
      const hasSentenceStop = at > i + 1 && /[。！？!?]|\.\s/.test(markdown.slice(i + 1, at));
      const math =
        at > i + 1 &&
        !/\s/.test(markdown[i + 1]!) &&
        !/\s/.test(markdown[at - 1]!) &&
        !(startsCurrency && (closesCurrency || hasSentenceStop));
      if (at >= 0 && at < line.end && math) {
        out.push([i, at + 1]);
        i = at + 1;
        continue;
      }
    }
    i += 1;
  }
  return out;
}

/** A list's own number or letter at the start of a line: "1. ", "- 2) ", "a. ". Four digits are a year. */
const ITEM_RE = /^\s*(?:>\s*)*(?:[-*+]\s+)?(?:(?:\*\*|__)?(?:\d{1,3}|[a-zA-Z])[.)、](?:\*\*|__)?\s+)?/;
/** Words that make a bold opening a statement of its own, not the name of what follows. */
const STATES_RE =
  /\d|〔|\b(?:is|are|was|were|be|has|have|had|do|does|did|can|cannot|may|must|shall|will|should|not|no|never|none|yes|fell|rose|grew|won|lost|pay|own|end|[a-z]{3,}ed|(?<=\s)(?!(?:term|date|finding|right|risk|obligation|fee|cost|result|limit|limitation|method|condition|damage|service|payment|deliverable|exception|change|figure|note|point|step|issue|source|detail|warrant(?:ie)|part(?:ie)|dut(?:ie)|remed(?:ie)|penalt(?:ie))s\b)[a-z]{3,}s)\b|n['’]t\b|[是为应须不无有可由已了没未能会]|下降|降低|减少|上升|增长|增加|转移|终止|承担|生效|失效|成立/i;

/**
 * How far into a line its opening label goes (56.0): the item's number, and a bold name before the sentence
 * ("**Title.** Passes on payment"). Its stop ended a "sentence" with nothing to check, so a list of five
 * checked items read as five more that were not. A bold opening that may state something is left a sentence.
 */
function labelEnd(text: string): number {
  const item = ITEM_RE.exec(text)![0].length;
  const bold = /^(\*\*|__)([^*_]{1,40}?)[.。]?\1[.。]?\s*(?=\S)/.exec(text.slice(item));
  const name = bold?.[2]!.trim();
  if (!name || STATES_RE.test(name) || name.split(/\s+/).length > 5 || (/[一-鿿]/.test(name) && name.length > 8)) return item;
  // Only a marker after it: the bold words are what it stands behind.
  return words(text.slice(item + bold![0].length)) ? item + bold![0].length : item;
}

/** The sentences of one line of prose, split at the same ends `citations.ts` uses. */
function proseUnits(markdown: string, line: Line): Unit[] {
  const protectedAt = protectedSpans(markdown, line);
  const inProtected = (at: number) => protectedAt.some(([s, e]) => at >= s && at < e);
  const out: Unit[] = [];
  const stops = sentenceEndRe();
  stops.lastIndex = line.start;
  let unitStart = line.start;
  const label = line.start + labelEnd(markdown.slice(line.start, line.end));
  let m: RegExpExecArray | null;
  while ((m = stops.exec(markdown)) !== null) {
    if (m.index >= line.end) break;
    if (m.index < label || inProtected(m.index)) continue;
    if (markdown[m.index] === "." && isAbbreviationStop(markdown, m.index)) continue;
    let end = m.index + m[0].length;
    // "**Title passes.** 〔p1 …〕": the closing stars go with it, or they are a sentence and the marker is theirs (56.0).
    if (!/\s$/.test(m[0])) end += /^(?:\*{1,3}|_{1,3})(?=\s|〔|$)/.exec(markdown.slice(end, line.end))?.[0].length ?? 0;
    out.push({ start: unitStart, end });
    unitStart = end;
  }
  if (unitStart < line.end) out.push({ start: unitStart, end: line.end });
  return out;
}

/** The sentence's words: markers, decoration and list bullets gone. */
function words(raw: string): string {
  let text = markdownToPlainText(raw.replace(citationRe(), " "))
    .replace(/\s+/g, " ")
    // A marker taken out leaves the space that was before it: "30% , the
    // balance" is not how the sentence reads.
    .replace(/\s+([,.!?;:，。！？；：])/g, "$1")
    .trim();
  for (;;) {
    const next = text.replace(/^(?:\d+[.)、]|[-*+>])\s+/, "");
    if (next === text) return text;
    text = next;
  }
}

/** A clause on its own: without the comma or "and" that joined it to the one before. */
function clauseWords(claim: string): string {
  return words(claim).replace(/^[\s,;:，；、]+/, "").replace(/^(?:and|but|while)\s+/i, "");
}

/**
 * Which unit a marker stands behind: the text just before it — `claimBefore`'s
 * rule, because a marker is evidence for the sentence that ends where it
 * starts. A marker with no text before it (a line that opens with one) stands
 * behind what follows it.
 */
function ownerOf(markdown: string, units: readonly Unit[], index: number): number {
  let at = index - 1;
  while (at >= 0 && /\s/.test(markdown[at]!)) at -= 1;
  if (at >= 0) {
    for (let i = 0; i < units.length; i += 1) {
      if (at >= units[i]!.start && at < units[i]!.end) return i;
    }
  }
  for (let i = 0; i < units.length; i += 1) {
    if (index >= units[i]!.start && index < units[i]!.end) return i;
  }
  return -1;
}

/**
 * Pure structural framing / meta-summary lead-ins carry zero documentary
 * assertions of their own (SYSTEM_INSTRUCTIONS forbids markers on reasoning),
 * so excluding them keeps `unchecked` strictly reserved for uncited claims.
 */
export function isFramingSentence(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/[%‰‱$€£¥￥]|["“”「」『』]/.test(t) || quantities(t).length > 0) return false;
  if (
    /^(?:recorded|noted|saved(?:\s+to\s+(?:the\s+)?record)?|updated\s+(?:the\s+)?record|已记录|已记入记录|已保存至记录)\s*[:：—-]/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/\d/.test(t)) return false;
  if (/[:：]$/.test(t)) return true;
  if (
    /^(?:below\s+(?:is|are)|the\s+following\s+(?:table|list|section|summary|comparison)|here\s+(?:is|are)\s+(?:a|the)\s+(?:summary|comparison|breakdown|overview|list|table)|in\s+(?:summary|conclusion|short|brief)\s*,|to\s+(?:summarize|sum\s+up)\s*,|overall\s*,|taken\s+together\s*,|based\s+on\s+the\s+(?:above|foregoing|cited\s+passages)\s*,)/i.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /^(?:以下(?:是|为)|下面(?:是|为)|综上所述[，,]?|总(?:体|的)(?:而言|来说)[，,]?|简而言之[，,]?|概括(?:而言|来说)[，,]?|根据上述(?:内容|条款)[，,]?)/.test(
      t,
    )
  ) {
    return true;
  }
  return false;
}

export function answerSentences(markdown: string): AnswerSentence[] {
  const tables = answerTables(markdown);
  const rowAtStart = new Map<number, { table: AnswerTable; row: AnswerRow }>();
  for (const table of tables) for (const row of table.rows) rowAtStart.set(row.start, { table, row });

  const units: Unit[] = [];
  let fence: string | null = null;
  let math = false;
  for (const line of linesOf(markdown)) {
    const trimmed = markdown.slice(line.start, line.end).trim();
    const fenceMark = /^(?:```+|~~~+)/.exec(trimmed)?.[0] ?? null;
    if (fence) {
      if (fenceMark && trimmed.startsWith(fence)) fence = null;
      continue;
    }
    if (fenceMark) {
      fence = fenceMark;
      continue;
    }
    if (math) {
      if (trimmed.includes("$$")) math = false;
      continue;
    }
    if (trimmed.startsWith("$$")) {
      if (!trimmed.slice(2).includes("$$")) math = true;
      continue;
    }
    const row = rowAtStart.get(line.start);
    if (row) {
      units.push({ start: line.start, end: line.end, row });
      continue;
    }
    // A table's header and delimiter lines carry no claim of their own.
    if (tables.some((t) => line.start >= t.start && line.start < t.end)) continue;
    // Blank lines are nothing, and a thematic break is not a sentence.
    if (!trimmed || /^#{1,6}(\s|$)/.test(trimmed) || /^(?:[-*_]\s*){3,}$/.test(trimmed)) continue;
    units.push(...proseUnits(markdown, line));
  }

  const citations = extractCitations(markdown);
  const owners = citations.map((c) => ownerOf(markdown, units, c.index));
  const sentences: AnswerSentence[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    const text = unit.row ? rowClaim(unit.row.table, unit.row.row) : words(markdown.slice(unit.start, unit.end));
    // A span with no words — a bare marker, a stray pipe — is not a sentence.
    if (!text) continue;
    const mine = citations.filter((_, at) => owners[at] === i);
    if (mine.length === 0 && !unit.row && isFramingSentence(text)) continue;
    // `〔—〕`: the model says the document does not contain this — no claim about the page to check (v44).
    if (mine.length === 0 && !unit.row && hasNotInDocumentMark(markdown.slice(unit.start, unit.end))) continue;
    sentences.push({
      text,
      start: unit.start,
      end: unit.end,
      citations: mine,
      ...(unit.row ? { row: unit.row } : {}),
    });
  }
  return sentences;
}

/** How bad a level is for a sentence; the worst one wins. */
const SEVERITY: Record<TrustLevel, number> = { none: -1, verified: 0, check: 1, notFound: 2 };

/**
 * The state one sentence settles into, from the levels its markers were read
 * at and whether any of them is still being checked. The rule, in one place,
 * so a caller with its own checks (the evaluation) reaches the same states as
 * the app. Only for a sentence that has markers: a sentence with none is
 * `unchecked`, and is never verified.
 */
export function sentenceState(levels: readonly TrustLevel[], checking = false): SentenceState {
  if (levels.includes("notFound")) return "notFound";
  if (levels.includes("check")) return "check";
  if (levels.includes("verified")) return "verified";
  return checking ? "pending" : "noQuote";
}

/**
 * Whether every number a sentence states is stated in `evidence`.
 *
 * The quantity reader is deliberately exact and narrow (`quantities.ts`): it
 * only ever says "the text the answer cites states these numbers" — never that
 * the sentence is right, and never that a number is wrong. A sentence that
 * states no numbers, or an answer with no located citations, has nothing local
 * to say and is false here.
 */
export function numbersInEvidence(text: string, evidence: string): boolean {
  if (!evidence) return false;
  return numbersIn(quantities(evidence, { implicit: true }), text);
}

/** The same rule with the evidence already read, so one answer reads it once. */
function numbersIn(context: readonly Quantity[], text: string): boolean {
  const stated = quantities(text);
  return stated.length > 0 && stated.every((q) => statedIn(q, context));
}

/** The text the answer's own located citations rest on — its only local evidence. */
function citedPassages(path: string, sentences: readonly AnswerSentence[]): string {
  const parts: string[] = [];
  for (const sentence of sentences) {
    for (const c of sentence.citations) {
      const check = cachedCitationCheck(path, c);
      if (check?.status !== "located") continue;
      if (check.passage) parts.push(check.passage);
      if (c.quote) parts.push(c.quote);
    }
  }
  return parts.join("\n");
}

const COMPARES =
  /\b(?:more|less|fewer|higher|lower|faster|slower|better|worse|larger|smaller|longer|shorter|above|below|over|under|ahead|behind|beats?|outperform\w*|improv\w*|reduc\w*|gap|versus|vs)\b|比|高出|低出|多出|高于|低于|优于|劣于|快于|慢于|领先|落后|相差|差距/i;

/**
 * A comparison with a figure and no marker (58.0): "2.1 points over LRU" is worked out from what the answer cites,
 * and nothing held it to that. The quick model is asked of it beside those passages; this is what it is given.
 */
export function isUncitedComparison(sentence: AnswerSentence): boolean {
  return sentence.citations.length === 0 && !sentence.row && COMPARES.test(sentence.text) && quantities(sentence.text).length > 0;
}

/** Those of an answer, each with the cited text it is read beside. */
export function uncitedComparisons(path: string, markdown: string): Array<{ claim: string; passage: string }> {
  const sentences = answerSentences(markdown);
  const passage = citedPassages(path, sentences);
  return passage ? sentences.filter(isUncitedComparison).map((s) => ({ claim: s.text, passage })) : [];
}

/**
 * Every sentence of the answer with the state of its evidence, read from the
 * checks the chips already ran (`citation-check.ts`).
 *
 * `asOf` is what those checks stood at when the caller read them (the answer's
 * tally): unused here, it makes a memoized caller read the states again when a
 * check lands — a dependency the React Compiler can see, where an
 * eslint-suppressed extra one kept it off the component (47.0).
 */
export function sentenceStates(path: string, markdown: string, asOf?: unknown): SentenceRow[] {
  void asOf;
  const sentences = answerSentences(markdown);
  // Read once: the answer's own cited text is the evidence every sentence with
  // no marker is checked against.
  const cited = citedPassages(path, sentences);
  const evidence = quantities(cited, { implicit: true });
  return sentences.map((sentence) => {
    if (sentence.citations.length === 0) {
      if (isUncitedComparison(sentence) && readingOf(sentence.text, cited)) {
        return { sentence, state: "check", reason: "mismatch", numbersInEvidence: false };
      }
      return {
        sentence,
        state: "unchecked",
        reason: "noMarker",
        numbersInEvidence: numbersIn(evidence, sentence.text),
      };
    }
    const levels: TrustLevel[] = [];
    let worst: { reason: SentenceReason; level: TrustLevel; claim: string; unstated?: string[] } | null = null;
    let checking = false;
    for (const c of sentence.citations) {
      const claim = claimBefore(markdown, c.index);
      const check = withClaim(
        cachedCitationCheck(path, c),
        claim,
        c.quote,
        path,
        coCitationsBefore(markdown, c.index),
      );
      const reason: SentenceReason = check?.status ?? "pending";
      if (!check) checking = true;
      const level = citationLevel(reason);
      levels.push(level);
      if (!worst || SEVERITY[level] > SEVERITY[worst.level]) {
        worst = { reason, level, claim, unstated: check?.unstated };
      }
    }
    return {
      sentence,
      state: sentenceState(levels, checking),
      reason: worst!.reason,
      ...(worst!.unstated ? { unstated: worst!.unstated } : {}),
      ...(sentence.citations.length > 1 && !sentence.row ? { clause: clauseWords(worst!.claim) } : {}),
      numbersInEvidence: false,
    };
  });
}

export interface SentenceTally {
  /** Every sentence of the answer — the line's denominator (20.0). */
  total: number;
  verified: number;
  check: number;
  notFound: number;
  noQuote: number;
  unchecked: number;
  /** Sentences whose checks are still running. */
  pending: number;
  /** Of `unchecked`: those whose numbers the answer's own cited text states. */
  numbersInEvidence: number;
}

/** Count one answer's sentences by state. */
export function sentenceTally(rows: readonly SentenceRow[]): SentenceTally {
  const out: SentenceTally = {
    total: rows.length,
    verified: 0,
    check: 0,
    notFound: 0,
    noQuote: 0,
    unchecked: 0,
    pending: 0,
    numbersInEvidence: 0,
  };
  for (const row of rows) {
    out[row.state] += 1;
    if (row.state === "unchecked" && row.numbersInEvidence) out.numbersInEvidence += 1;
  }
  return out;
}

/** A sentence of an answer whose citation was found on its page. */
export interface VerifiedSentence {
  claim: string;
  page: number;
  quote: string;
}

/**
 * The sentences of an answer whose evidence holds, each with the page and the
 * words that confirm it. What "keep the verified sentences" writes to the
 * record: each becomes an entry whose evidence is already known to be on its
 * page, so it arrives in the record as *found on page N* rather than as a
 * claim to be checked.
 *
 * Read from the sentence table, so what is kept is exactly what the line under
 * the answer counted as verified (20.0): a sentence one of whose quoted
 * markers failed is not kept, and a table row is only as verified as its
 * least-verified cell.
 */
export function verifiedSentences(path: string, markdown: string): VerifiedSentence[] {
  const out: VerifiedSentence[] = [];
  const seen = new Set<string>();
  for (const row of sentenceStates(path, markdown)) {
    if (row.state !== "verified") continue;
    const distinctRowPages = new Set(row.sentence.citations.flatMap((c) => c.pages)).size;
    for (const c of row.sentence.citations) {
      if (!c.quote) continue;
      const scopedClaim = claimBefore(markdown, c.index);
      const check = withClaim(
        cachedCitationCheck(path, c),
        scopedClaim,
        c.quote,
        path,
        coCitationsBefore(markdown, c.index),
      );
      if (check?.status !== "located" || !check.page) continue;
      const said = row.sentence.row
        ? distinctRowPages > 1
          ? scopedClaim || rowClaim(row.sentence.row.table, row.sentence.row.row)
          : rowClaim(row.sentence.row.table, row.sentence.row.row)
        : scopedClaim || sentenceBefore(markdown, c.index);
      const claim = markdownToPlainText(said);
      const dedupeKey = row.sentence.row && distinctRowPages > 1 ? `${claim}|${check.page}` : claim;
      if (!claim || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({ claim, page: check.page, quote: c.quote });
    }
  }
  return out;
}
