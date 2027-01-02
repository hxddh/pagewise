import type { Swept } from "./read-sweep";
import type { UIMessage } from "ai";
import { claimedActions, DONE_AS, doneBy, INVERSE, mayAskFor, stillAsked, triedBy, type AskedAction, type Named } from "./asked-action";
import { taskInText } from "./asked-task";
import { isAppNote } from "./citation-fixes";
import { hasContentWords, inContext } from "./content-words";
import { activeFindings, readerOwns } from "./finding-store";
import { getMarks } from "./mark-store";
import type { PageWiseMessageMetadata } from "./message-metadata";
import { READ_TOOL } from "./document-tool-names";
import { collectVisitedPages, wholePages } from "./read-pages";
import { tokenize } from "./ranked-search";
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
  /** The last question before it that stands by itself (61.0). */
  before?: string;
  /** The answer being gone on with, when this is one. */
  resumed: UIMessage["parts"];
  /** What was done for the questions before, and not undone since. */
  doneBefore: ReadonlySet<AskedAction>;
  /** What was said where it was done. */
  doneAbout?: string;
  /** Every page read in the conversation so far, with those its answers were given to open with. */
  readBefore: readonly number[];
  /** All of the pages were read for it before it was asked (62.0): what that came to. */
  swept?: Swept;
}

export const NO_HISTORY: RunHistory = { question: "", resumed: [], doneBefore: new Set(), readBefore: [] };

export function runHistory(messages: readonly UIMessage[]): RunHistory {
  const at = messages.map((m) => m.role).lastIndexOf("user");
  const doneBefore = new Set<AskedAction>();
  const about: string[] = [];
  messages.slice(0, Math.max(0, at)).forEach((m, i) => {
    for (const part of m.parts) {
      const action = doneBy(resultOf(part));
      if (!action) continue;
      // Marked, and then taken back: it is not marked.
      if (INVERSE[action]) doneBefore.delete(INVERSE[action]);
      doneBefore.add(action);
      about.push(textOf(messages[i - 1]?.parts ?? []), textOf(m.parts));
    }
  });
  return {
    question: at < 0 ? "" : textOf(messages[at]!.parts),
    before: messages.slice(0, Math.max(0, at)).filter((m) => m.role === "user").map((m) => textOf(m.parts)).filter((said) => hasContentWords(said) && inContext(said, "-") === said).at(-1),
    resumed: messages.slice(at + 1).flatMap((m) => m.parts),
    doneBefore,
    doneAbout: about.join("\n"),
    readBefore: messages.flatMap((m) => [...collectVisitedPages(m.parts), ...((m.metadata as PageWiseMessageMetadata | undefined)?.openingPages ?? [])]),
  };
}

/** Said of a time before, or with the verb alone. */
const EARLIER = /\b(?:already|earlier|before|previous(?:ly)?)\b|之前|此前|先前|早前|刚才|上次|原先|前面|[出注记录亮]过/i;
const DEED = /\b(?:highlight|mark|record|not)(?:s|ed|ing)?\b|\b(?:have|has|been|now|also|you|requested|asked|down|added|it|them|this|these|that|those|as|your)\b|标[出注记]|高亮|记录|已经?|为您|为你|帮您|帮你|全部|现在|[我您你]/gi;

/**
 * Whether what was done before is what `said` speaks of (62.0): one old mark bore out every later "I have highlighted
 * it". It is, unless the sentence names something, in the same script, that neither the old ones nor what was said of them do.
 */
function speaksOf(said: string, old: string): boolean {
  const han = (words: string) => /\p{Script=Han}/u.test(words);
  const named = tokenize(said.replace(DEED, " ")).filter((word) => !han(word) || word.length > 1);
  if (EARLIER.test(said) || named.length === 0 || han(said) !== han(old)) return true;
  const known = new Set(tokenize(old));
  return named.some((word) => known.has(word));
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
export function runActions(path: string | null, { question, before = "", resumed, doneBefore, doneAbout = "" }: RunHistory) {
  const done = new Set<AskedAction>();
  const read = new Set<number>(collectVisitedPages(resumed));
  /** Of those, the ones read from end to end. */
  const whole = new Set<number>(resumed.flatMap((part) => (isToolUIPart(part) && part.state === "output-available" && getToolName(part) === READ_TOOL ? wholePages(part.output, part.input) : [])));
  /** What the reader said last, and since then: whether anything was done, and what was tried and came to nothing. */
  let latest = "";
  /** The last of their words that name something to look for; a follow-up names none. */
  let topic = "";
  let acted = false;
  const failed = new Set<AskedAction>();
  /** What they asked for by name that no tool has done (61.0). */
  let undone: Named[] = [];
  const hear = (words: string) => {
    latest = readersOwn(words);
    undone = stillAsked(undone, latest);
    if (hasContentWords(words)) {
      topic = inContext(words, before);
      if (topic === words) before = words;
    }
    acted = false;
    failed.clear();
  };
  const did = (action: AskedAction | null) => {
    if (!action) return;
    acted = true;
    done.add(action);
    failed.delete(action);
    undone = undone.filter((named) => !DONE_AS[named].includes(action));
  };
  hear(question);
  for (const part of resumed) {
    steerOf(part).forEach(hear);
    did(doneBy(resultOf(part)));
  }
  const marks = () => (path ? getMarks(path) : []);
  const entries = () => (path ? activeFindings(path) : []);
  /** Said to have been done, and not so. */
  const untrue = (action: AskedAction, said = "") => {
    if (done.has(action)) return false;
    if (action === "mark" || action === "record") {
      const old = action === "mark" ? marks().filter((m) => m.origin === "assistant").map((m) => m.text) : entries().map((f) => f.claim);
      return (old.length === 0 && !doneBefore.has(action)) || !speaksOf(said, [...old, doneAbout].join("\n"));
    }
    if (doneBefore.has(action)) return false;
    if (action === "unmark") return marks().length > 0;
    if (action === "withdraw") return entries().some((f) => !readerOwns(f) && f.origin !== "sample");
    return true;
  };
  const mayAsk = () => mayAskFor(latest, { again: doneBefore.size > 0, undo: marks().length + entries().length > 0 });
  return {
    read,
    whole,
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
    /** What the reader is to be told is not done: what `written` says was, what was asked for, tried, and failed, and what was asked for by name, unless there is no such thing to do it to. */
    notDone: (written: string, nothingThere = false): AskedAction[] => [
      ...new Set([
        ...claimedActions(written, untrue),
        ...(mayAsk().length > 0 ? failed : []),
        // Of an undoing, what is there to be undone.
        ...(nothingThere ? [] : undone).flatMap((named): AskedAction[] => (named !== "undo" ? [named] : DONE_AS.undo.filter((action) => untrue(action)).slice(0, 1))),
      ]),
    ],
  };
}
