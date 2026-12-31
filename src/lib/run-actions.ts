import type { UIMessage } from "ai";
import { claimedActions, doneBy, INVERSE, wantedActions, type AskedAction } from "./asked-action";
import { extractCitations } from "./citations";
import { isAppNote } from "./citation-fixes";
import { activeFindings, readerOwns } from "./finding-store";
import { getMarks } from "./mark-store";
import type { PageWiseMessageMetadata } from "./message-metadata";
import { splitQuote } from "./quoted-draft";
import { collectVisitedPages } from "./read-pages";
import { getToolName, isToolUIPart } from "./tool-part";

const textOf = (parts: ReadonlyArray<{ type: string }>) => parts.map((p) => (p.type === "text" ? (p as { text?: string }).text ?? "" : "")).join(" ").trim();
const resultOf = (part: UIMessage["parts"][number]) => (isToolUIPart(part) && part.state === "output-available" ? { toolName: getToolName(part), output: part.output } : null);

/** What the reader said while an answer was written, which is kept in it; not the app's own notes. */
const steerOf = (part: UIMessage["parts"][number]) => {
  const note = part as unknown as { type: string; id?: string; parts?: Array<{ type: string }> };
  return note.type === "steering-message" && !isAppNote(note.id ?? "") ? [textOf(note.parts ?? [])] : [];
};

/** What the conversation brings to a run (59.0): a retry goes on from an answer that had read and marked already, and was told it had done neither. */
export interface RunHistory {
  question: string;
  /** What the reader said before it, while answers were written too. */
  earlier: string[];
  /** The answer being gone on with, when this is one. */
  resumed: UIMessage["parts"];
  /** What was done for the questions before, and not undone since. */
  doneBefore: ReadonlySet<AskedAction>;
  /** Every page read in the conversation so far, with those its answers were given to open with. */
  readBefore: readonly number[];
}

export const NO_HISTORY: RunHistory = { question: "", earlier: [], resumed: [], doneBefore: new Set(), readBefore: [] };

export function runHistory(messages: readonly UIMessage[]): RunHistory {
  const at = messages.map((m) => m.role).lastIndexOf("user");
  const doneBefore = new Set<AskedAction>();
  for (const part of messages.slice(0, Math.max(0, at)).flatMap((m) => m.parts)) {
    const action = doneBy(resultOf(part));
    if (!action) continue;
    // Marked, and then taken back: it is not marked.
    if (INVERSE[action]) doneBefore.delete(INVERSE[action]);
    doneBefore.add(action);
  }
  return {
    question: at < 0 ? "" : textOf(messages[at]!.parts),
    earlier: messages.slice(0, Math.max(0, at)).flatMap((m) => (m.role === "user" ? [textOf(m.parts)] : m.parts.flatMap(steerOf))),
    resumed: messages.slice(at + 1).flatMap((m) => m.parts),
    doneBefore,
    readBefore: messages.flatMap((m) => [...collectVisitedPages(m.parts), ...((m.metadata as PageWiseMessageMetadata | undefined)?.openingPages ?? [])]),
  };
}

const plain = (words: string) => words.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * What a run was asked to do, has done, and has not (58.0). What was done is what the tools' results say, this run's and
 * the resumed answer's; what there is to do, and whether what an answer says it did is there, the marks and the record.
 */
export function runActions(path: string | null, { question, earlier, resumed, doneBefore }: RunHistory) {
  const done = new Set<AskedAction>();
  const read = new Set<number>(collectVisitedPages(resumed));
  let said: string[] = [];
  const asks = () => wantedActions(question, said, earlier);
  /** "Mark the warranty too": what was marked before it was asked for is not that. */
  const hear = (words: string) => {
    said = [...said, words];
    for (const again of asks().pressing) done.delete(again);
    return asks().pressing.length > 0;
  };
  for (const part of resumed) {
    steerOf(part).forEach(hear);
    const action = doneBy(resultOf(part));
    if (action) done.add(action);
  }
  const mine = () => (path ? getMarks(path).filter((m) => m.origin === "assistant") : []);
  const entries = () => (path ? activeFindings(path).filter((f) => !readerOwns(f) && f.origin !== "sample") : []);
  /** The marks an answer quotes the words of. */
  const spokenOf = (answer: string) => {
    const quoted = extractCitations(answer).map((c) => plain(c.quote ?? "")).filter((q) => q.length >= 4);
    return mine().some((m) => quoted.some((q) => plain(m.text).includes(q) || q.includes(plain(m.text))));
  };
  /** Asked for, and still to do: a mark that is there needs no making, and where there is none there is nothing to take back. */
  const open = (action: AskedAction, answer: string) =>
    action === "mark" ? !spokenOf(answer) : action === "unmark" ? mine().length > 0 : action === "withdraw" ? entries().length > 0 : true;
  /** Said to have been done, and not so. */
  const untrue = (action: AskedAction) => {
    if (done.has(action) || doneBefore.has(action)) return false;
    if (action === "mark") return mine().length === 0;
    if (action === "unmark") return path !== null && getMarks(path).length > 0;
    if (action === "withdraw") return entries().length > 0;
    return action === "export" || !path || activeFindings(path).length === 0;
  };
  return {
    read,
    hear,
    did: (result: unknown) => {
      const action = doneBy(result);
      if (action) done.add(action);
    },
    /** Whether anything asked for was done. */
    any: () => asks().wanted.some((a) => done.has(a)),
    /** What was asked for and is not done, `pressing` by the reader's latest words, and what `answer` says was done that was not. */
    missing: (answer: string) => {
      const { wanted, pressing } = asks();
      const asked = wanted.filter((a) => !done.has(a) && open(a, answer));
      return { asked, pressing: asked.filter((a) => pressing.includes(a)), claimed: claimedActions(answer).filter((a) => !asked.includes(a) && untrue(a)) };
    },
  };
}

const WHOLE =
  /\b(?:all|every|each)\s+(?:of\s+)?(?:the\s+|its\s+|these\s+)?(?:\d+\s+)?pages?\b|\b(?:whole|entire|full|complete)\s+(?:document|pdf|paper|contract|agreement|book|report|file|manual|text|thing)\b(?!\s+(?:clause|provision|section))|\bcover\s+to\s+cover\b|全文|全篇|通篇|通读|整[份本篇部个](?:文档|文件|合同|协议|论文|报告|书|手册|pdf)?|(?:所有|全部|每一?)\s*\d*\s*(?:的)?页/i;
const OVERALL = /\b(?:summar\w*|review|overview|outline|translate|proofread|read|go\s+through|check|analy[sz]e|list|extract|find|mark|highlight|what(?:['’]s|\s+is)\s+\w+\s+about)\b|总结|概括|摘要|概述|归纳|梳理|审[查阅核]|检查|通读|翻译|校对|分析|列出|提取|找出|标[出注]/i;
/** "Summarize this contract", and nothing said of a part of it. */
const SUMMARY = /\b(?:summar\w+(?:\s+of)?|overview\s+of)\s+(?:this|the)\s+(?:(?:whole|entire|full)\s+)?(?:document|pdf|paper|contract|agreement|book|report|file|manual)\s*(?:$|[.,;!?])|(?:总结|概括|概述|归纳)(?:一下)?(?:这|本|该|整)[份本篇部个]?(?:文档|文件|合同|协议|论文|报告|书|手册)(?:的(?:主要)?内容)?(?:$|[，。,.！!？?])/i;

/** Whether a question is about the whole document (59.0): only then does how much of it was read go under the answer. */
export function asksForWhole(question: string): boolean {
  const said = splitQuote(question).rest;
  return SUMMARY.test(said) || (WHOLE.test(said) && OVERALL.test(said));
}
