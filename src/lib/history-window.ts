import type { UIMessage } from "ai";
import { sanitizeForPrompt } from "./agent-view-context";
import { isAppNote } from "./citation-fixes";
import { setEarlierTurns } from "./earlier-turns";
import { getPageWiseMetadata } from "./message-metadata";
import { pruneToolOutputsForHistory } from "./prune-chat-history";
import { carriesPassage, cutQuote } from "./quote-cut";
import { splitQuote, withQuote } from "./quoted-draft";
import { estimateTokens } from "./token-estimate";

/**
 * What actually travels to the model, as opposed to what the reader can see.
 *
 * Two things were being paid for every turn that nobody was reading:
 *
 * 1. **Reasoning from earlier turns.** It is produced as billed output, stored
 *    with the message so its fold can be opened, and then — because
 *    `convertToModelMessages` faithfully turns a stored `reasoning` part back
 *    into reasoning content — sent again as input on every later turn. Ten
 *    turns in, each question pays for nine turns of old thinking. Providers do
 *    not need it: the answer that followed it is right there.
 *
 * 2. **Every turn, forever.** Tool outputs are already compacted between turns,
 *    but the questions and answers themselves grew without bound until a long
 *    session hit the model's context limit — which arrives as a failure rather
 *    than as a degradation.
 *
 * Both are trimmed on the way out only. The transcript on screen and on disk
 * keeps everything.
 */

/**
 * The share of the model's window the conversation so far may take, and its ceiling (52.0). It was
 * twelve turns for every model: a long conversation was forgotten by one with room for all of it,
 * and twelve long answers alone overfilled a small local one.
 */
const HISTORY_SHARE = 0.2;
const MAX_HISTORY_TOKENS = 60_000;

export function historyBudget(contextTokens: number): number {
  return Math.min(MAX_HISTORY_TOKENS, Math.floor(contextTokens * HISTORY_SHARE));
}

/**
 * What is left of the budget once it has been overrun and the oldest turns have gone.
 *
 * Dropping only what no longer fits would drop a turn on every question from then on, and the note that
 * stands for them is at the front of every provider's cache prefix: each question would miss the cache on
 * the whole conversation. Dropped in one go down to this, the prefix then stays as it is for many turns.
 */
const KEEP_AFTER_DROP = 0.6;

/**
 * Questions from dropped turns quoted in the note.
 *
 * Every dropped question used to be quoted, at up to 60 characters each, in a
 * line describing itself as a summary — so the note grew without bound exactly
 * as the conversation it was compacting did. A hundred turns in it was several
 * thousand characters of uncacheable prefix.
 */
const NOTE_QUESTIONS = 6;

/** A user turn and the assistant turn that answered it count as one turn. */
function turnBoundaries(messages: UIMessage[]): number[] {
  const starts: number[] = [];
  messages.forEach((message, i) => {
    if (message.role === "user") starts.push(i);
  });
  return starts;
}

/** `keep`: only the replies that are nothing but reasoning go (DeepSeek, `prepareHistoryForModel`). */
export function stripReasoningParts<M extends UIMessage>(messages: M[], keep = false): M[] {
  let changed = false;
  const next: M[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      next.push(message);
      continue;
    }
    // `reasoning-file` too: AI SDK 7 can attach files to reasoning, and they
    // are the same billed-again-every-turn input the reasoning text is.
    const parts = message.parts.filter((part) => part.type !== "reasoning" && part.type !== "reasoning-file");
    if (parts.length === message.parts.length || (keep && parts.some((p) => p.type !== "step-start"))) {
      next.push(message);
      continue;
    }
    changed = true;
    // A reply that was only reasoning — a run stopped while it was still
    // thinking — becomes an empty message once the reasoning goes. Providers
    // reject those, and the send path's empty-message guard already ran before
    // this point, so the message has to go with it.
    if (parts.every((p) => p.type === "step-start")) continue;
    next.push({ ...message, parts } as M);
  }
  return changed ? next : messages;
}

/**
 * Earlier answers without what the app told the model while they were written (60.0): "do not write the answer again" stood
 * in every later turn as the reader's words, right before the question. The step begun for it goes with it, so that what
 * was said before and after is one answer.
 */
export function withoutAppNotes<M extends UIMessage>(messages: M[]): M[] {
  return messages.flatMap((message) => {
    const parts = message.parts as ReadonlyArray<{ type: string; id?: string }>;
    const note = (i: number) => parts[i]?.type === "steering-message" && isAppNote(parts[i]!.id ?? "");
    const kept = parts.filter((p, i) => !note(i) && !(p.type === "step-start" && note(i - 1)));
    if (kept.length === parts.length) return [message];
    return kept.every((p) => p.type === "step-start") ? [] : [{ ...message, parts: kept } as unknown as M];
  });
}

/** A tool result from an earlier turn is a line or two by the time it is sent again (`prune-chat-history.ts`). */
const OLD_RESULT_CHARS = 400;

function turnTokens(messages: readonly UIMessage[]): number {
  let tokens = 0;
  for (const message of messages) {
    for (const part of message.parts) {
      // Reasoning is here only when it is to be sent.
      if (part.type === "text" || part.type === "reasoning") tokens += estimateTokens(part.text);
      else if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
        const { input, output } = part as { input?: unknown; output?: unknown };
        tokens += estimateTokens(JSON.stringify(input ?? "") + (JSON.stringify(output ?? "") ?? "").slice(0, OLD_RESULT_CHARS));
      }
    }
  }
  return tokens;
}

/**
 * How many of the oldest turns go, from what each costs. It replays the conversation from its start, so
 * the answer — and with it the cut, the note and the cached prefix — depends only on the turns there
 * were, and stays put until the budget is overrun again. The last turn and the one before it always stay.
 */
export function droppedTurnCount(sizes: readonly number[], budget: number): number {
  let start = 0;
  let sum = 0;
  sizes.forEach((size, i) => {
    sum += size;
    if (sum <= budget) return;
    while (start < i - 1 && sum > budget * KEEP_AFTER_DROP) sum -= sizes[start++]!;
  });
  return start;
}

/**
 * Replace the oldest turns with a single note, put at the front of the first question kept, once the
 * conversation takes more than `budget` tokens.
 *
 * The note is assembled locally from the messages themselves — no model call to
 * summarize a conversation, which would be paying to save money.
 */
export function windowHistory<M extends UIMessage>(messages: M[], budget: number): M[] {
  const starts = turnBoundaries(messages);
  const droppedTurns = droppedTurnCount(
    starts.map((start, i) => turnTokens(messages.slice(start, starts[i + 1] ?? messages.length))),
    budget,
  );
  setEarlierTurns([]);
  if (droppedTurns === 0) return messages;

  const cutIndex = starts[droppedTurns]!;
  if (cutIndex <= 0) return messages;
  setEarlierTurns(
    starts.slice(0, droppedTurns).map((start, i) => ({
      question: firstText(messages[start]),
      answer: messages
        .slice(start + 1, starts[i + 1])
        .flatMap((m) => m.parts.flatMap((p) => (p.type === "text" && p.text.trim() ? [p.text.trim()] : [])))
        .join("\n\n"),
    })),
  );

  // The most recent of the dropped questions: the ones a follow-up is likeliest
  // to be reaching back to. Older ones are counted, not quoted.
  const questions: string[] = [];
  for (const start of starts.slice(0, droppedTurns).slice(-NOTE_QUESTIONS)) {
    const text = firstText(messages[start]);
    // What was asked, not the passage over it.
    if (text) questions.push(text.length > 60 ? `${text.slice(0, 60)}…` : text);
  }

  const note =
    `[Earlier in this conversation: ${droppedTurns} exchange` +
    `${droppedTurns === 1 ? "" : "s"}` +
    (questions.length > 0
      ? `, the most recent about — ${questions.join("; ")}`
      : "") +
    '. Their full text is omitted here: search with `in: ["conversation"]` has it.]';

  // The note opens the first kept question (v47), rather than standing as a
  // user message of its own before it: two user messages in a row are
  // rejected by chat templates that require turns to alternate (some local
  // Mistral and Llama ones). The cut is always at a user turn.
  const first = messages[cutIndex]!;
  if (first.role === "user") {
    return [{ ...first, parts: [{ type: "text", text: note }, ...first.parts] } as M, ...messages.slice(cutIndex + 1)];
  }
  const summary = {
    id: `history-window-${cutIndex}`,
    role: "user",
    parts: [{ type: "text", text: note }],
  } as unknown as M;

  return [summary, ...messages.slice(cutIndex)];
}

function firstText(message: UIMessage | undefined): string {
  if (!message) return "";
  for (const part of message.parts) {
    if (part.type === "text" && part.text?.trim()) {
      return (splitQuote(part.text).rest.trim() || part.text.trim()).replace(/\s+/g, " ");
    }
  }
  return "";
}

/**
 * Each earlier question with the place it was asked at (52.0), which travelled with that question alone:
 * "and what does it say about the deadline?" reached a model that had never been told which clause "it" was.
 * The newest question's own is richer, and put on by the agent (`buildViewContextInstructions`).
 */
export function withAskedPlaces<M extends UIMessage>(messages: M[]): M[] {
  const newest = messages.map((m) => m.role).lastIndexOf("user");
  return messages.map((message, i) => {
    const asked = message.role === "user" && i < newest ? getPageWiseMetadata(message)?.asked : undefined;
    if (!asked || asked.page <= 0) return message;
    const said = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    const words = asked.selection?.text && !carriesPassage(said, asked.selection.text) ? `: "${sanitizeForPrompt(asked.selection.text, 400)}"` : "";
    const about = asked.selection
      ? ` about ${asked.selection.kind === "region" ? "a region boxed" : "this passage"} on page ${asked.selection.page}${words}`
      : "";
    return { ...message, parts: [...message.parts, { type: "text", text: `\n\n(Asked with page ${asked.page} in view${about}.)` }] } as M;
  });
}

/** Passages quoted for a model with more room than this one, cut to what this one can hold (`quote-cut.ts`). */
function fitQuotes<M extends UIMessage>(messages: M[], contextTokens: number): M[] {
  return messages.map((message) => {
    if (message.role !== "user") return message;
    let changed = false;
    const parts = message.parts.map((part) => {
      if (part.type !== "text") return part;
      const { quote, rest } = splitQuote(part.text);
      const cut = quote && cutQuote(quote, contextTokens);
      if (!cut || cut === quote) return part;
      changed = true;
      return { ...part, text: withQuote(cut, rest) };
    });
    return changed ? { ...message, parts } : message;
  });
}

/**
 * Questions one after another as one message (55.0): a question stopped before its first word has no answer,
 * and a server that wants the turns to alternate (Mistral's and Gemma's templates) refused every question
 * after it. What each brought, files and all, stays with it and in order.
 */
export function mergeNeighbouringQuestions<M extends UIMessage>(messages: M[]): M[] {
  const out: M[] = [];
  for (const message of messages) {
    const last = out.at(-1);
    if (message.role !== "user" || last?.role !== "user") {
      out.push(message);
      continue;
    }
    const between = { type: "text", text: "\n\n(That question went unanswered. The next one:)\n\n" };
    out[out.length - 1] = { ...message, parts: [...last.parts, between, ...message.parts] } as M;
  }
  return out.length === messages.length ? messages : out;
}

/**
 * Everything above, in the order the send path wants it. `keepReasoning` for a model whose API wants its
 * earlier thinking back (54.0): DeepSeek refuses a request that offers tools and leaves any of it out.
 */
export function prepareHistoryForModel<M extends UIMessage>(messages: M[], contextTokens = 128_000, keepReasoning = false): M[] {
  const budget = historyBudget(contextTokens);
  const whole = fitQuotes(stripReasoningParts(messages, keepReasoning), contextTokens);
  // A conversation that ends in an answer is a retry going on from it (53.0): what it read is this run's, and
  // the run fits it to the window (`compactRunMessages`), not what earlier turns may take (Codex on #268).
  const resumed = whole.at(-1)?.role === "assistant" ? whole.slice(-1) : [];
  let kept = withoutAppNotes(whole.slice(0, whole.length - resumed.length));
  // The last answer's pages go along whole for a follow-up, up to 36,000 characters: more than a small window holds.
  const last = [...kept].reverse().find((m) => m.role === "assistant");
  if (last && estimateTokens(JSON.stringify(last.parts)) > budget) kept = pruneToolOutputsForHistory(kept, 0) as M[];
  return mergeNeighbouringQuestions(withAskedPlaces([...windowHistory(kept, budget), ...resumed]));
}
