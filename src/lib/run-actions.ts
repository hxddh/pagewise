import type { UIMessage } from "ai";
import { claimedActions, doneBy, INVERSE, mayAskFor, triedBy, type AskedAction } from "./asked-action";
import { taskInText } from "./asked-task";
import { isAppNote } from "./citation-fixes";
import { hasContentWords } from "./content-words";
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
  /** The answer being gone on with, when this is one. */
  resumed: UIMessage["parts"];
  /** What was done for the questions before, and not undone since. */
  doneBefore: ReadonlySet<AskedAction>;
  /** Every page read in the conversation so far, with those its answers were given to open with. */
  readBefore: readonly number[];
}

export const NO_HISTORY: RunHistory = { question: "", resumed: [], doneBefore: new Set(), readBefore: [] };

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
    resumed: messages.slice(at + 1).flatMap((m) => m.parts),
    doneBefore,
    readBefore: messages.flatMap((m) => [...collectVisitedPages(m.parts), ...((m.metadata as PageWiseMessageMetadata | undefined)?.openingPages ?? [])]),
  };
}

/** What the reader said in `words`: a checklist or a memo is the app's own wording, and only what was added to it is theirs (60.0). */
function readersOwn(words: string): string {
  const task = taskInText(words, (key) => key);
  return task ? (task.said ?? "") : words;
}

/**
 * What a run has done, and what it says it did and has not (58.0): by the tools' results, this run's and the resumed
 * answer's, and by the marks and the record. Whether the reader asked for it, the model is asked (60.0).
 */
export function runActions(path: string | null, { question, resumed, doneBefore }: RunHistory) {
  const done = new Set<AskedAction>();
  const read = new Set<number>(collectVisitedPages(resumed));
  /** What the reader said last, and since then: whether anything was done, and what was tried and came to nothing. */
  let latest = "";
  /** The last of their words that name something to look for; a follow-up names none. */
  let topic = "";
  let acted = false;
  const failed = new Set<AskedAction>();
  const hear = (words: string) => {
    latest = readersOwn(words);
    if (hasContentWords(words)) topic = words;
    acted = false;
    failed.clear();
  };
  const did = (action: AskedAction | null) => {
    if (!action) return;
    acted = true;
    done.add(action);
    failed.delete(action);
  };
  hear(question);
  for (const part of resumed) {
    steerOf(part).forEach(hear);
    did(doneBy(resultOf(part)));
  }
  const marks = () => (path ? getMarks(path) : []);
  const entries = () => (path ? activeFindings(path) : []);
  /** Said to have been done, and not so. */
  const untrue = (action: AskedAction) => {
    if (done.has(action) || doneBefore.has(action)) return false;
    if (action === "mark") return !marks().some((m) => m.origin === "assistant");
    if (action === "unmark") return marks().length > 0;
    if (action === "withdraw") return entries().some((f) => !readerOwns(f) && f.origin !== "sample");
    return action === "export" || entries().length === 0;
  };
  const mayAsk = () => mayAskFor(latest, { again: doneBefore.size > 0, undo: marks().length + entries().length > 0 });
  return {
    read,
    hear,
    topic: () => topic,
    acted: () => acted,
    /** What the reader's latest words may ask for; the rest is for the model to say. */
    mayAsk,
    step: ({ toolCalls, toolResults }: { toolCalls?: ReadonlyArray<unknown>; toolResults?: ReadonlyArray<unknown> }) => {
      const results = (toolResults ?? []).map(doneBy);
      if (!results.some(Boolean)) for (const action of (toolCalls ?? []).map(triedBy)) if (action) failed.add(action);
      results.forEach(did);
    },
    /** What the reader is to be told is not done: what `written` says was, and what was asked for, tried, and failed. */
    notDone: (written: string): AskedAction[] => [...new Set([...claimedActions(written).filter(untrue), ...(mayAsk().length > 0 ? failed : [])])],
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
