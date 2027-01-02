/**
 * Applying a run's citation corrections to its answer text (38.0–47.0), split out
 * of `run-citation-check.ts` (47.0) so the margin's reply card and conversation
 * search can show an answer the way the chat does without loading the
 * verification engine. Depends on `citations.ts` (the marker grammar) alone.
 */
import { doneBy } from "./asked-action";
import { citationRe, extractCitations, hasNotInDocumentMark, isAbbreviationStop, notInDocumentRe, parseCitation } from "./citations";
import { getToolName, isToolUIPart } from "./tool-part";

/** On the note that something asked for was not done (58.0): neither the reader's words nor a check of the answer's quotes. */
export const ACTION_CHECK_ID = "action-check";
export const CITATION_CHECK_ID = "citation-check";
export const CITATION_MISSING_ID = `${CITATION_CHECK_ID}:missing`;

/** Sent when an answer gave up with the question's pages unread (48.0): settles like the missing-citations note. */
export const CITATION_UNREAD_ID = `${CITATION_MISSING_ID}:unread`;

/** "Let me read pages 2 to 9": what the model would do next, not an answer. */
export const READ_ON_RE =
  /\b(?:let(?:'|’)?s|let me|i(?:'|’)ll|i will|we(?:'|’)ll|we will|i need to|we (?:would )?need to|you (?:might|would|may) need to)\s+(?:\w+\s+){0,3}?(?:read|search|look at|check|review)\b[^.\n]{0,60}\b(?:pages?|sections?|document)\b|(?:接下来|让我|我将|我会|我需要|需要)[^。\n]{0,12}(?:阅读|读取|查看|搜索|查阅)[^。\n]{0,20}(?:页|文档|章节)/i;

/** Whether a steering message is the app's citation check rather than the reader's words. */
export function isCitationCheckMessage(id: string): boolean {
  return id.startsWith(CITATION_CHECK_ID);
}

/** Whether a steering message is any of the app's own notes. */
export function isAppNote(id: string): boolean {
  return isCitationCheckMessage(id) || id.startsWith(ACTION_CHECK_ID);
}

export function isMissingCitationCheckMessage(id: string): boolean {
  return id.startsWith(CITATION_MISSING_ID);
}

/** One line of a correction: `〔p3 "old"〕 → The sentence as it should read 〔p4 "new"〕.` */
/** A whole citation marker, inner `〔2024〕` included — the grammar `citations.ts` reads answers with. */
const MARKER = citationRe().source.replace("〔(", "〔(?:");
const FIX_LINE = new RegExp(`^\\s*(?:(?:[-*•]|\\d+[.)])\\s*)?(${MARKER})(?:\\s*\\(occurrence (\\d+)\\))?\\s*(?:→|->|=>)\\s*(.*)$`);
/** The same as models also write it (58.0): the arrow inside the brackets, other brackets, or none. */
const LOOSE_FIX_LINE =
  /^\s*(?:(?:[-*•]|\d+[.)])\s*)?([〔【（([])?\s*((?:p{1,2}\.?\s*\d|第\s*\d)[^"“「『\n]{0,16}?(?:"[^\n]+?"|“[^\n]+?”|「[^\n]+?」|『[^\n]+?』)?)\s*([〕】）)\]])?(?:\s*\(occurrence (\d+)\))?\s*(?:→|->|=>)\s*(.*)$/i;
/** What such a line looks like while it is still being written. */
const FIX_LINE_BEGUN = /^\s*(?:(?:[-*•]|\d+[.)])\s*)?(?:〔|p{1,2}\.?\s*\d+(?:-\d+)?\s*["“])[^\n]*$/i;

/** A line that gives a sentence its quote (59.0), as it is written or still being written: `2 → 〔p3 "…"〕`, `(2): 〔…`, `**2.** →`. */
const NUMBER = String.raw`^[\s\-*•>|([【]*(?:(?:sentence|line|第|句)\s*)?(\d{1,2})(?!\d)[\s*\])】|句条.、:：]*`;
const QUOTE_LINE = new RegExp(`${NUMBER}(?:$|[-=–—]\\s*(?:$|〔)|→|->|=>|〔)`, "i");
const NUMBERED = new RegExp(NUMBER, "i");
/** An arrow with a quote after it, or nothing. */
const TO_QUOTE = /(?:→|->|=>)\s*(?:$|〔)/;

/**
 * The lines of a reply that give the numbered sentences their quotes, those that can be read (60.0): a number too high,
 * or a marker not closed, costs that line and not the answer, which was replaced by all of them. Null when the reply is
 * something else, such as the answer again.
 */
export function quoteLines(reply: string, sentences: readonly string[]): Array<{ line: string; n: number; marks: string }> | null {
  if (sentences.length === 0) return null;
  const out: Array<{ line: string; n: number; marks: string }> = [];
  const lines = reply.split("\n").filter((l) => l.trim());
  let quotes = 0;
  let others = 0;
  for (const line of lines) {
    const cites = extractCitations(line);
    const before = cites.length > 0 ? line.slice(0, cites[0]!.index) : line;
    const number = NUMBERED.exec(before);
    // The sentence itself may stand before its quote, with its number or without.
    const lead = before.slice(number?.[0].length ?? 0).replace(/[-=–—→>\s*]+$/, "").trim();
    const n = number ? Number(number[1]) : TO_QUOTE.test(line) && lead ? sentences.findIndex((s) => s.includes(lead)) + 1 : 0;
    const about = sentences[n - 1];
    const own = cites.length > 0 && about !== undefined && (!lead || about.includes(lead.slice(0, 20)));
    if (own) out.push({ line, n, marks: cites.map((c) => c.raw).join(" ") });
    if (own || QUOTE_LINE.test(line) || TO_QUOTE.test(line)) quotes += 1;
    else if (cites.length > 0) others += 1;
  }
  // Nothing but citations, for no one can say which sentence.
  if (quotes === 0) return lines.length > 0 && lines.every((l) => /〔/.test(l) && !/[\p{L}\p{N}]/u.test(l.replace(citationRe(), ""))) ? [] : null;
  return quotes > others ? out : null;
}

const ROW = /^\s*\|/;

/** `text` with each quote put where its sentence ends, before the stop. */
function withQuotes(text: string, sentences: readonly string[], quotes: ReadonlyArray<{ n: number; marks: string }>): string {
  // The sentences are given with a table's rows after the prose, wherever the table stands: each kind is looked for in its own lines.
  const from = { row: 0, prose: 0 };
  const puts = sentences.flatMap((sentence, i) => {
    const kind = ROW.test(sentence) ? "row" : "prose";
    let at = text.indexOf(sentence, from[kind]);
    while (at >= 0 && ROW.test(text.slice(text.lastIndexOf("\n", at) + 1)) !== (kind === "row")) at = text.indexOf(sentence, at + 1);
    if (at < 0) return [];
    from[kind] = at + sentence.length;
    const marks = quotes.find((q) => q.n === i + 1)?.marks;
    if (!marks) return [];
    const rest = text.slice(from[kind]);
    const stop = rest.search(/[。！？!?\n]|(?<!\d)\.(?!\d)(?=\s|$)/);
    const end = from[kind] + (stop < 0 ? rest.length : stop);
    // Inside a row's last cell.
    return [{ at: text.slice(0, end).replace(/\s*\|?\s*$/, "").length, marks }];
  });
  return puts.sort((a, b) => b.at - a.at).reduce((s, { at, marks }) => `${s.slice(0, at)}${HAN.test(s.charAt(at - 1)) ? "" : " "}${marks}${s.slice(at)}`, text);
}

interface FixLine {
  /** The marker it corrects, in the answer's brackets. */
  raw: string;
  occurrence?: number;
  said: string;
  loose?: boolean;
}

function fixLine(line: string): FixLine | null {
  const m = FIX_LINE.exec(line);
  if (m) return { raw: m[1]!, said: m[3]!.trim(), ...(m[2] ? { occurrence: Number(m[2]) } : {}) };
  const l = LOOSE_FIX_LINE.exec(line);
  if (!l || !parseCitation(l[2]!)) return null;
  let said = l[5]!.trim();
  // The bracket that opened before the page closes after the sentence.
  const closes = l[1] && !l[3] && /[〕】）)\]]$/.test(said) && (!said.endsWith("〕") || said.split("〔").length < said.split("〕").length);
  if (closes) said = said.slice(0, -1).trim();
  return { raw: `〔${l[2]!}〕`, said, loose: true, ...(l[4] ? { occurrence: Number(l[4]) } : {}) };
}

/**
 * Corrections applied where they belong (38.0).
 */
export function applyCitationFixes<P extends { type: string; text?: string; id?: string }>(parts: readonly P[]): P[] {
  return fixCitations(parts).parts;
}

export interface CitationFixOutcome<P> {
  parts: P[];
  /** Correction lines placed on their sentences (or 1 when a missing-citation rewrite replaced the uncited answer). */
  applied: number;
  /** Of those, the quotes the check named that were put right (56.0): a statement taken out is not a correction. */
  corrected: number;
  /** Statements taken out, since the document does not support them. */
  removed: number;
  /** The answer was written again because it quoted nothing. */
  rewritten?: boolean;
}

/**
 * `applyCitationFixes` with what it did (39.0/41.0), for a run that finished or was
 * stopped (`finished: false`: a last line still being written is dropped, not
 * applied half-written). When removing the unsupported sentences would take
 * away more than half of the answer, they are kept instead — with the check's
 * failed marks on them — rather than leaving the reader a gutted reply.
 */
export function fixCitations<P extends { type: string; text?: string; id?: string }>(
  parts: readonly P[],
  opts: { finished?: boolean } = {},
): CitationFixOutcome<P> {
  const said = answerParts(parts);
  const first = fixCitationsWith(said, opts.finished ?? true, true);
  const kept = first.deleted * 2 > first.answerChars ? fixCitationsWith(said, opts.finished ?? true, false) : first;
  return opts.finished === false ? kept : { ...kept, parts: withoutEchoes(kept.parts) };
}

/** Lines of the answer said again beside its correction lines (58.0) stand once, where they were. */
function withoutEchoes<P extends { type: string; text?: string; id?: string }>(parts: readonly P[]): P[] {
  const at = parts.findIndex((p) => p.type === "steering-message" && isCitationCheckMessage(p.id ?? ""));
  if (at < 0) return [...parts];
  const lines = (p: P) => (p.type === "text" ? (p.text ?? "").split("\n") : []);
  const said = new Set(parts.slice(0, at).flatMap(lines).map((l) => l.trim()).filter((l) => l.length > 5));
  return parts.flatMap((p, i) => {
    if (i < at || p.type !== "text" || !lines(p).some((l) => said.has(l.trim()))) return [p];
    const text = lines(p).filter((l) => !said.has(l.trim())).join("\n").trim();
    return text ? [{ ...p, text }] : [];
  });
}

/** Tools that only find out. */
const LOOKING = new Set(["read", "search", "look", "outline"]);
/** As long, words before a look are said on the way to it, whatever they say. */
const MAX_ASIDE = 200;

/**
 * An answer without what was said before looking (61.0): "I will read page 2", or that the document has nothing of it,
 * stood above the answer found there. What quotes the document stays, and so does all of it when no answer came after.
 */
function withoutAsides<P extends { type: string; text?: string; id?: string }>(parts: readonly P[]): readonly P[] {
  const ends = (p: P) => p.type === "step-start" || p.type === "steering-message";
  const aside = (p: P, i: number) => {
    if (p.type !== "text" || !p.text?.trim() || extractCitations(p.text).some((c) => c.quote)) return false;
    if (p.text.length > MAX_ASIDE && !hasNotInDocumentMark(p.text) && !READ_ON_RE.test(p.text)) return false;
    const after = parts.slice(i + 1);
    const end = after.findIndex(ends);
    const tools = after.slice(0, end < 0 ? undefined : end).filter((x) => isToolUIPart(x as never));
    if (tools.length === 0 || !tools.every((x) => LOOKING.has(getToolName(x as never)))) return false;
    // Up to the reader's next words, which have an answer of their own.
    const next = after.findIndex((x) => x.type === "steering-message" && !isAppNote(x.id ?? ""));
    const rest = after.slice(0, next < 0 ? undefined : next);
    return rest.slice(rest.map((x) => isToolUIPart(x as never)).lastIndexOf(true) + 1).some((x) => x.type === "text" && x.text?.trim());
  };
  return parts.some(aside) ? parts.filter((p, i) => !aside(p, i)) : parts;
}

/** The parts of an answer that are the answer. */
export const answerParts = <P extends { type: string; text?: string; id?: string }>(parts: readonly P[]): readonly P[] => withoutAsides(withoutActionReplies(parts));

const sentencesOf = (text: string) => text.split(/(?<=[。！？!?])|(?<=\.)\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 5);

/**
 * What a model says to the app's question whether something was to be done (60.0): "—", or the answer over again. It is
 * shown only where something was then done, and not when it says what the answer said.
 */
function withoutActionReplies<P extends { type: string; text?: string; id?: string }>(parts: readonly P[]): readonly P[] {
  const asked = (p: P) => p.type === "steering-message" && Boolean(p.id?.startsWith(ACTION_CHECK_ID));
  if (!parts.some(asked)) return parts;
  let asking = false;
  let acted = false;
  let said = "";
  return parts.filter((p) => {
    if (p.type === "steering-message") [asking, acted] = [asked(p), false];
    else if (asking && isToolUIPart(p as never)) acted ||= (p as { state?: string }).state === "output-available" && doneBy({ toolName: getToolName(p as never), output: (p as { output?: unknown }).output }) !== null;
    if (p.type !== "text" || !p.text?.trim()) return true;
    const again = sentencesOf(p.text).filter((x) => said.includes(x)).length * 2 >= Math.max(1, sentencesOf(p.text).length);
    if (asking && said && (!acted || again || !p.text.replace(notInDocumentRe(), "").trim())) return false;
    said += `${p.text}\n`;
    return true;
  });
}

function fixCitationsWith<P extends { type: string; text?: string; id?: string }>(
  parts: readonly P[],
  finished: boolean,
  allowDelete: boolean,
): CitationFixOutcome<P> & { deleted: number; answerChars: number } {
  const at = parts.findIndex((p) => p.type === "steering-message" && typeof p.id === "string" && isCitationCheckMessage(p.id));
  if (at < 0) return { parts: [...parts], applied: 0, corrected: 0, removed: 0, deleted: 0, answerChars: 0 };
  const steer = parts[at]!;
  if (typeof steer.id === "string" && isMissingCitationCheckMessage(steer.id)) {
    // Both stages in one run (47.0): the missing-citations nudge, then a check of the
    // rewrite's citations. Settle the rewrite first, then apply the check's fix lines to it.
    const later = parts.findIndex(
      (p, i) => i > at && p.type === "steering-message" && typeof p.id === "string" && isCitationCheckMessage(p.id) && !isMissingCitationCheckMessage(p.id),
    );
    if (later >= 0) {
      const first = fixCitationsAt(parts.slice(0, later), at, true, allowDelete);
      const merged = [...first.parts, ...parts.slice(later)];
      const second = fixCitationsAt(merged, first.parts.length, finished, allowDelete);
      return { ...second, applied: first.applied + second.applied, rewritten: first.rewritten };
    }
  }
  return fixCitationsAt(parts, at, finished, allowDelete);
}

function fixCitationsAt<P extends { type: string; text?: string; id?: string }>(
  parts: readonly P[],
  at: number,
  finished: boolean,
  allowDelete: boolean,
): CitationFixOutcome<P> & { deleted: number; answerChars: number } {
  const none = { parts: [...parts], applied: 0, corrected: 0, removed: 0, deleted: 0, answerChars: 0 };
  // The check read the last step's text (the parts after its step-start); occurrences count there.
  const lastText = parts.slice(0, at).map((p) => (p.type === "text" && p.text ? "t" : p.type)).lastIndexOf("t");
  const stepStart = parts.slice(0, Math.max(0, lastText)).map((p) => p.type).lastIndexOf("step-start");
  const answerIdx = parts.map((p, i) => (i > stepStart && i < at && p.type === "text" && p.text ? i : -1)).filter((i) => i >= 0);
  if (answerIdx.length === 0) return none;
  const answerChars = answerIdx.reduce((n, j) => n + parts[j]!.text!.length, 0);

  // What answers the note: up to the reader's next words, which have a reply of their own, and
  // after the last page read, since "let me read those" is not the answer (48.0).
  const nextSaid = parts.findIndex((p, i) => i > at && p.type === "steering-message" && !(typeof p.id === "string" && isCitationCheckMessage(p.id)));
  const replyEnd = nextSaid < 0 ? parts.length : nextSaid;
  const lastTool = parts.map((p, i) => i > at && i < replyEnd && /^(?:tool-|dynamic-tool)/.test(p.type)).lastIndexOf(true);
  const texts = parts.map((p, i) => (i > at && i < replyEnd && p.type === "text" && p.text ? i : -1)).filter((i) => i >= 0);
  const idx = texts.filter((i) => i > lastTool);
  const reply = { idx, before: texts.filter((i) => i <= lastTool), text: idx.map((i) => parts[i]!.text!).join("\n").trim() };
  const without = (drop: readonly number[]) => parts.filter((_, i) => !drop.includes(i));

  // Missing-citations nudge: when the follow-up step produced a newly cited rewrite,
  // drop the prior uncited answer parts so the reader sees one clean cited answer (41.0).
  const steerPart = parts[at]!;
  if (typeof steerPart.id === "string" && isMissingCitationCheckMessage(steerPart.id)) {
    if (!finished) {
      // Stopped in the middle of them: quotes not checked go nowhere.
      const left = parts.map((p, i) => (reply.idx.includes(i) && p.text!.split("\n").some((l) => QUOTE_LINE.test(l)) ? { ...p, text: withoutFixLines(p.text!).trim() } : p));
      return { ...none, parts: left.filter((p, i) => p.text || !reply.idx.includes(i)) };
    }
    const unread = steerPart.id.startsWith(CITATION_UNREAD_ID);
    // Quotes for its sentences (59.0): each goes to its own, and the answer stays as it was written.
    const note = steerPart.text ?? (steerPart as { parts?: Array<{ text?: string }> }).parts?.map((p) => p.text ?? "").join("\n") ?? "";
    const asked = [...note.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]!);
    const quotes = quoteLines(reply.text, asked);
    if (quotes) {
      const put = (text: string) => withQuotes(text, asked, quotes);
      const settled = parts.map((p, i) => (answerIdx.includes(i) ? { ...p, text: put(p.text!) } : p));
      return { parts: settled.filter((_, i) => !reply.idx.includes(i) && !reply.before.includes(i)), applied: quotes.length > 0 ? 1 : 0, corrected: 0, removed: 0, rewritten: quotes.length > 0, deleted: 0, answerChars };
    }
    const cited = extractCitations(reply.text).length > 0;
    const replaces =
      cited ||
      // A rewrite that says the document does not contain it (`〔—〕`) is a retraction the
      // nudge asks for, not a duplicate: it replaces the unsupported answer too.
      (reply.text.length >= 20 && hasNotInDocumentMark(reply.text)) ||
      // What it wrote once it had read the pages stands for "not in the document", quoted or
      // not — unless it only says what it will read next.
      (unread && reply.text.length > 0 && !READ_ON_RE.test(reply.text));
    // Asked to read on by an answer that had quoted some of it: that stays, unless it is said again (61.0).
    const had = unread ? answerIdx.flatMap((i) => extractCitations(parts[i]!.text!)).filter((c) => c.quote) : [];
    if (replaces && had.length > 0 && !had.some((c) => reply.text.includes(c.raw))) {
      const held = parts.map((p, i) => (answerIdx.includes(i) ? { ...p, text: [...p.text!.matchAll(notInDocumentRe())].reduce((s, [mark]) => replaceSentence(s, mark, ""), p.text!) } : p));
      return { parts: held.filter((_, i) => !reply.before.includes(i)), applied: 1, corrected: 0, removed: 0, rewritten: true, deleted: 0, answerChars };
    }
    if (replaces) return { parts: without([...answerIdx, ...reply.before]), applied: 1, corrected: 0, removed: 0, rewritten: true, deleted: 0, answerChars };
    // A rewrite that still quotes nothing, and retracts nothing, is the same answer a second
    // time (45.0: the reader saw both, one under the other). Keep the one they read first.
    if (reply.idx.length + reply.before.length > 0) {
      return { parts: without([...reply.idx, ...reply.before]), applied: 0, corrected: 0, removed: 0, deleted: 0, answerChars };
    }
    return none;
  }

  // Asked for one line per citation, some models write the whole answer again (48.0): the reader
  // saw it twice. The new one stands where it keeps at least half the first one's sentences.
  if (finished && !reply.text.split("\n").some(fixLine) && extractCitations(reply.text).length > 0) {
    const first = answerIdx.map((i) => parts[i]!.text!).join("\n").trim();
    if (reply.text === first) return { parts: without(reply.idx), applied: 0, corrected: 0, removed: 0, deleted: 0, answerChars };
    const said = sentencesOf(first);
    if (said.length > 1 && said.filter((x) => reply.text.includes(x)).length * 2 >= said.length) {
      const corrected = extractCitations(first).filter((c) => !reply.text.includes(c.raw)).length;
      return { parts: without([...answerIdx, ...reply.before]), applied: 1, corrected, removed: 0, deleted: 0, answerChars };
    }
  }

  let applied = 0;
  let corrected = 0;
  let removed = 0;
  let deleted = 0;
  /** Markers a removed sentence took with it: a later line for one of them corrects nothing. */
  const takenOut = new Set<string>();
  /** Lines counted for each marker: no more than it is there. */
  const counted = new Map<string, number>();
  const count = (raw: string) => {
    const n = (counted.get(raw) ?? 0) + 1;
    counted.set(raw, n);
    if (n <= siteList(raw).length) corrected += 1;
  };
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
  /** A correction line, naming its marker as the answer writes it. */
  const lineIn = (line: string): FixLine | null => {
    const m = fixLine(line);
    if (!m?.loose || siteList(m.raw).length > 0) return m;
    const [mine] = extractCitations(m.raw);
    const words = (quote: string | null) => (quote ?? "").replace(/[\s"'“”‘’]+/g, "");
    const theirs = answerIdx.flatMap((j) => extractCitations(parts[j]!.text!)).find((c) => `${c.pages}` === `${mine!.pages}` && words(c.quote) === words(mine!.quote));
    return theirs ? { ...m, raw: theirs.raw } : m;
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
      const m = lineIn(line);
      if (m) siteList(m.raw);
    }
  }
  for (let i = at + 1; i < out.length; i += 1) {
    const part = out[i]!;
    if (part.type !== "text" || !part.text) continue;
    const kept: string[] = [];
    const lines = part.text.split("\n");
    lines.forEach((line, n) => {
      const m = lineIn(line);
      const unfinished = !finished && i === lastFixPart && n === lines.length - 1;
      let done = false;
      if (unfinished && (m || FIX_LINE_BEGUN.test(line))) {
        done = true; // dropped, not applied or leaked half-written
      } else if (m && !m.said && !allowDelete) {
        done = true; // the sentence stays, its failed mark says why
      } else if (m) {
        const list = siteList(m.raw);
        const site = m.occurrence ? list[m.occurrence - 1] : list.find(Boolean);
        if (site) {
          // Asked for the sentence with its quotes: a line in a shape of its own that has none is not one to put in.
          const usable = !m.loose || !m.said || extractCitations(m.said).length > 0;
          const edit = usable ? correctionAt(out[site.j]!.text!, m.raw, m.said, site.pos) : null;
          if (edit) {
            const was = out[site.j]!.text!.slice(edit.start, edit.oldEnd);
            out[site.j] = { ...out[site.j]!, text: edit.text };
            shift(site.j, edit.start, edit.oldEnd, edit.newEnd - edit.oldEnd);
            applied += 1;
            if (m.said) count(m.raw);
            else {
              removed += 1;
              deleted += edit.oldEnd - edit.start;
              for (const c of extractCitations(was)) takenOut.add(c.raw);
            }
            done = true;
          }
        } else if (list.length > 0 && list.some((s) => s === null)) {
          // A second bad citation in a sentence already replaced by an earlier
          // fix line in this pass: supersede it instead of leaking raw `〔…〕 → …`.
          applied += 1;
          if (!takenOut.has(m.raw)) count(m.raw);
          done = true;
        }
      }
      // A fix line whose sentence is nowhere in the answer goes too (47.0): the live
      // view already hid it, and the sentence it meant keeps its failed mark.
      if (!done && m && finished) done = true;
      if (!done) kept.push(line);
    });
    const rest = kept.join("\n").trim();
    // A lead-in with nothing left under it ("Corrected:") goes with the lines it introduced.
    if (rest === part.text.trim()) continue;
    if (!rest || /^[^\n]{0,40}[:：]$/.test(rest)) emptied.add(i);
    else out[i] = { ...part, text: rest };
  }
  return { parts: out.filter((_, i) => !emptied.has(i)), applied, corrected, removed, deleted, answerChars };
}

/** Text with correction lines taken out: what a live answer shows while its correction streams (39.0/40.0). */
export function withoutFixLines(text: string): string {
  const lines = text
    .split("\n")
    .filter((line) => !fixLine(line) && !FIX_LINE_BEGUN.test(line) && !QUOTE_LINE.test(line));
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

const LIST_PREFIX_RE = /^([ \t]*(?:[-*•]|\d+[.)])[ \t]+)/;

/** Set phrases of every document, which say nothing of what a sentence is about. */
export const NO_SUBJECT_RE =
  /本?(?:合同|协议|文件|文档)|[甲乙丙]方|应当|可以|不得|必须|以及|或者|之日|其中|根据|按照|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]+|\b(?:the|and|for|with|that|this|from|are|was|were|has|have|had|not|but|its|which|shall|must|may|will|can|any|all|such|there|contract|agreement|document|page|section|states?|says?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:twen|thir|for|fif|six|seven|eigh|nine)t(?:y|een)|hundred|thousand)\b/gi;
const TAGS_RE = /<\/?[a-z][a-z0-9]*\s*\/?>/gi;

/** What words are about: the start of each longer word, Chinese by pairs, and figures of two digits or more. */
function subjects(text: string): Set<string> {
  const out = new Set<string>();
  const said = text.normalize("NFKC").toLowerCase();
  for (const [n] of said.matchAll(/\d[\d,.]*\d/g)) out.add(n.replace(/,/g, ""));
  for (const [w] of said.replace(NO_SUBJECT_RE, " ").matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}]){3,}/gu)) {
    if (!/\p{Script=Han}/u.test(w)) out.add(w.slice(0, 5));
    else for (let i = 0; i + 2 <= w.length; i += 1) out.add(w.slice(i, i + 2));
  }
  return out;
}
const meet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some((x) => b.has(x));
const unmarked = (text: string) => text.replace(citationRe(), " ").replace(TAGS_RE, " ");
const HAN = /\p{Script=Han}/u;
const FIGURE = /[\d零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟]/;

/** One value in place of another: `$500` and `$450`, `New York` and `Delaware`. They share no word, and need not. */
function valueForValue(was: string, now: string): boolean {
  const [a, b] = [unmarked(was), unmarked(now)];
  if (subjects(a.replace(/\d/g, "")).size > 2 || subjects(b.replace(/\d/g, "")).size > 2) return false;
  if (!FIGURE.test(a) && !FIGURE.test(b)) return true;
  const unit = (t: string) => t.normalize("NFKC").toLowerCase().replace(/[^\p{L}%‰]|\p{Script=Han}(?<=[零〇一二两三四五六七八九十百千万亿])/gu, "").replace(NO_SUBJECT_RE, "");
  return unit(a) === unit(b);
}

/**
 * A correction where it belongs, or null when it must not be made (56.0). A model asked for "the whole
 * sentence as it should read" also sends the citation alone, a sentence about something else, or nothing:
 * put in as they were, each took a right answer out, and the reader was told it had been corrected. What is not
 * a correction of this sentence leaves it as it is, with the mark that says its quote failed.
 */
function correctionAt(text: string, raw: string, said: string, at: number): SentenceEdit | null {
  const whole = replaceSentenceAt(text, raw, said, at);
  if (!whole) return null;
  const was = text.slice(whole.start, whole.oldEnd);
  if (!said) {
    // Nothing after the arrow: this statement goes, unless another of its citations still stands for it.
    return extractCitations(was).some((c) => c.raw !== raw) ? null : whole;
  }
  const inRow = text[whole.start - 1] === "|" || text[whole.oldEnd] === "|" || /^\s*\|/.test(text.slice(text.lastIndexOf("\n", at) + 1, at));
  const about = subjects(inRow ? lineAt(text, at) : was);
  if (/[\p{L}\p{N}]/u.test(unmarked(said))) return meet(about, subjects(said)) || valueForValue(was, said) ? whole : null;
  // Citations alone: the sentence stays, and its marker is the new one where that quote can be about it.
  const now = extractCitations(said).filter((c) => c.quote);
  const marks = now.map((c) => c.raw).join(" ");
  if (now.length === 0 || marks === raw) return null;
  const quoted = now.map((c) => c.quote).join(" ");
  const sameScript = HAN.test(unmarked(was)) === HAN.test(quoted);
  if (sameScript && !meet(about, subjects(quoted))) return null;
  return { text: text.slice(0, at) + marks + text.slice(at + raw.length), start: at, oldEnd: at + raw.length, newEnd: at + marks.length };
}

/** The line `at` is on. */
function lineAt(text: string, at: number): string {
  const end = text.indexOf("\n", at);
  return text.slice(text.lastIndexOf("\n", at) + 1, end < 0 ? text.length : end);
}

/** The sentence carrying the citation `raw` found at `at` (an offset into `text`), replaced or removed. */
function replaceSentenceAt(text: string, raw: string, sentence: string, at: number): SentenceEdit | null {
  if (text.slice(at, at + raw.length) !== raw) return null;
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
  const inTableCell = (start > 0 && text[start - 1] === "|") || text[end] === "|";
  const rawLead = text.slice(start, at);
  const listLead = !inTableCell ? LIST_PREFIX_RE.exec(rawLead)?.[1] : undefined;
  const lead = listLead && sentence && !LIST_PREFIX_RE.test(sentence) ? listLead : rawLead.match(/^\s*/)![0];
  const before = text.slice(0, start) + lead;
  const after = text.slice(end);
  if (!sentence) {
    if (inTableCell) {
      // Keep cell intact with "—" rather than collapsing into `||` (41.0).
      return { text: `${before}—${after}`, start: before.length, oldEnd: end, newEnd: before.length + 1 };
    }
    const b = before.replace(/[ \t]+$/, "");
    const a = after.replace(/^[ \t]+/, "");
    const sep = b && a && !b.endsWith("\n") && !a.startsWith("\n") ? " " : "";
    // The spaces trimmed after the sentence went with it: offsets past them shift by them too.
    return { text: b + sep + a, start: b.length, oldEnd: end + (after.length - a.length), newEnd: b.length + sep.length };
  }
  // Never inject raw `|` inside a Markdown table cell when the model returned a full row,
  // while preserving verbatim pipes inside citation quotes and escaped `\|` delimiters (41.0).
  const safeSentence = inTableCell ? sanitizeTableCell(sentence) : sentence;
  // A space between Latin sentences; none after CJK, whose sentences run on.
  const gap = after && !/^[\s|]/.test(after) && !/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]$/.test(safeSentence) ? " " : "";
  return {
    text: before + safeSentence + gap + after,
    start: before.length,
    oldEnd: end,
    newEnd: before.length + safeSentence.length + gap.length,
  };
}

function sanitizeTableCell(sentence: string): string {
  const stripped = sentence.replace(/^\||\|$/g, "");
  const re = citationRe();
  let out = "";
  let last = 0;
  for (const m of stripped.matchAll(re)) {
    const start = m.index!;
    out += stripped.slice(last, start).replace(/(?<!\\)\s*\|\s*/g, " / ");
    out += m[0];
    last = start + m[0].length;
  }
  out += stripped.slice(last).replace(/(?<!\\)\s*\|\s*/g, " / ");
  return out.trim();
}

/**
 * An answer's text parts as the chat shows them (47.0), for the views that show
 * an answer outside it — the margin's reply card, conversation search. A finished
 * answer gets its corrections placed (the run normally stored them so already; a
 * run that ended after the reader switched documents did not), a live one has its
 * `〔…〕 → …` lines hidden after the check's message, as `MessageContent` does.
 */
export function answerTextParts<P extends { type: string; text?: string; id?: string }>(
  parts: readonly P[],
  finished: boolean,
): string[] {
  const fixed = fixCitations(parts, { finished }).parts;
  let afterCheck = false;
  const out: string[] = [];
  for (const p of fixed) {
    if (p.type === "steering-message" && typeof p.id === "string" && isCitationCheckMessage(p.id)) afterCheck = true;
    if (p.type !== "text" || typeof p.text !== "string") continue;
    const text = !finished && afterCheck ? withoutFixLines(p.text) : p.text;
    if (text.trim() || !afterCheck) out.push(text);
  }
  return out;
}

/** A right quote under a wrong page number, and the same quote on the page that has it (48.0, `citation-moves.ts`); applied by `answer-markdown.ts`. */
export interface CitationMove {
  /** The marker as the model wrote it. */
  raw: string;
  fixed: string;
  page: number;
}

/** The run's moves: found as each answer step ends, applied when the answer settles. */
let runMoves: CitationMove[] = [];

export function noteCitationMoves(moves: readonly CitationMove[]): void {
  runMoves.push(...moves);
}

export function takeCitationMoves(): CitationMove[] {
  const moves = runMoves;
  runMoves = [];
  return moves;
}
