import type { Context, ToolSet } from "@ai-sdk/provider-utils";
import { closeRunSteering, grantCorrectionSteps, heardSteers, noteRunNote, openRunSteering, waitingSteer } from "./agent-steering";

/** Steps a citation correction gets: read the pages it names, then answer. */
const CORRECTION_STEPS = 3;
import type { Agent, ChatTransport, UIMessageChunk } from "ai";
import { prepareHistoryForModel } from "./history-window";
import { applyCitationMoves } from "./answer-markdown";
import { ACTION_NOTE } from "./asked-action";
import { hasNotInDocumentMark } from "./citations";
import { ACTION_CHECK_ID, noteCitationMoves, takeCitationMoves } from "./citation-fixes";
import { setAgentRunAbortSignal, clearAgentRunAbortSignal, isTimeoutReason, noteRunTimedOut, consumeRunTimedOut } from "./agent-abort";
import { answerOfStep } from "./stray-thinking";
import { consumePendingAgentContext } from "./agent-view-context";
import { buildRuntimeContext } from "./agent-runtime-context";
import type { PageWiseMessageMetadata, PageWiseUIMessage } from "./message-metadata";
import { compressPageRanges } from "./page-ranges";
import { wholePages } from "./read-pages";
import { NO_HISTORY, runActions, runHistory, type RunHistory } from "./run-actions";
import type { Swept } from "./read-sweep";
import { createUsageMetadataTracker, noteClosestPassage, noteCoverage, noteNotDone, noteReadOn, openingPages } from "./run-metadata";

export interface PagewiseChatTransportOptions<
  CALL_OPTIONS,
  TOOLS extends ToolSet,
  RUNTIME_CONTEXT extends Context,
> {
  agent?: Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>;
  getAgent?: () =>
    | Promise<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>>
    | Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>;
  onError?: (error: unknown) => string;
  resolveModelLabel: () => Promise<string>;
  /** Whether the assistant model takes images (page screenshots are stripped otherwise). */
  resolveImagesAllowed: () => Promise<boolean>;
  /** The assistant model's window, which the conversation sent with a question is fitted to (52.0). */
  resolveContextTokens?: () => Promise<number | undefined>;
  /** Whether the model is to be sent its earlier thinking (`prepareHistoryForModel`). */
  resolveKeepsReasoning?: () => Promise<boolean>;
}

export class PagewiseChatTransport<
  CALL_OPTIONS = never,
  TOOLS extends ToolSet = {},
  RUNTIME_CONTEXT extends Context = Context,
> implements ChatTransport<PageWiseUIMessage>
{
  private agent: Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT> | undefined;
  private readonly getAgent?: () =>
    | Promise<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>>
    | Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>;
  private readonly onError: (error: unknown) => string;
  private readonly resolveModelLabel: () => Promise<string>;
  private readonly resolveImagesAllowed: () => Promise<boolean>;
  private readonly resolveContextTokens: () => Promise<number | undefined>;
  private readonly resolveKeepsReasoning: () => Promise<boolean>;

  constructor({
    agent,
    getAgent,
    onError = () => "An error occurred.",
    resolveModelLabel,
    resolveImagesAllowed,
    resolveContextTokens = async () => undefined,
    resolveKeepsReasoning = async () => false,
  }: PagewiseChatTransportOptions<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>) {
    this.agent = agent;
    this.getAgent = getAgent;
    this.onError = onError;
    this.resolveModelLabel = resolveModelLabel;
    this.resolveImagesAllowed = resolveImagesAllowed;
    this.resolveContextTokens = resolveContextTokens;
    this.resolveKeepsReasoning = resolveKeepsReasoning;
  }

  private async resolveAgent(): Promise<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>> {
    if (this.agent) return this.agent;
    if (!this.getAgent) throw new Error("Chat transport configured without an agent");
    const loaded = await this.getAgent();
    this.agent = loaded;
    return loaded;
  }

  async sendMessages({
    messages,
    abortSignal,
  }: Parameters<ChatTransport<PageWiseUIMessage>["sendMessages"]>[0]): Promise<
    ReadableStream<UIMessageChunk>
  > {
    const [
      agent,
      imagesAllowed,
      contextTokens,
      { convertToModelMessages, toUIMessageStream, experimental_createSteering },
      { validateChatMessagesForSend },
      { resolveStreamingTransform },
      { clearLookImages },
    ] = await Promise.all([
      this.resolveAgent(),
      this.resolveImagesAllowed(),
      this.resolveContextTokens(),
      import("ai"),
      import("./validate-chat-messages"),
      import("./stream-transform"),
      import("./agent-tools/tools/look"),
    ]);
    // An image the last run's `look` attached is that run's: on the Responses API it rides
    // in the tool result (look.ts), and history must not carry it into this one.
    clearLookImages();
    const validatedMessages = await validateChatMessagesForSend({
      messages,
      imagesAllowed,
      tools: agent.tools as Parameters<typeof validateChatMessagesForSend>[0]["tools"],
    });
    // Repairs are made to what the model is sent, never written back over the transcript the
    // reader sees (v33): a row validation drops is dropped from the request, not from the chat.

    // Trimmed on the way out only: reasoning from earlier turns is billed
    // output that would be re-charged as input on every later turn, and a long
    // conversation otherwise grows until it hits the model's context limit.
    // What is on screen and on disk is untouched.
    const modelMessages = await convertToModelMessages(
      prepareHistoryForModel(validatedMessages, contextTokens, await this.resolveKeepsReasoning()),
      { tools: agent.tools },
    );

    const model = await this.resolveModelLabel();
    const tracker = createUsageMetadataTracker(model);
    tracker.reset();

    // The reader can talk to this run while it works (agent-steering.ts).
    const steering = experimental_createSteering();
    const runtimeContext = buildRuntimeContext(consumePendingAgentContext());
    openRunSteering(steering, runtimeContext.viewingPage);
    let result;
    try {
      consumeRunTimedOut();
      setAgentRunAbortSignal(abortSignal);
      const history = runHistory(validatedMessages);
      const asked = runtimeContext.messageContext;
      let swept: Swept | undefined;
      if (asked?.readAll) {
        const { sweepDocument } = await import("./read-sweep");
        swept = await sweepDocument(asked.path, asked.totalPages, history.before ? `${history.before}\n${history.question}` : history.question, asked.readAll, abortSignal, asked);
        asked.swept = swept.hint;
      }
      result = await agent.stream({
        prompt: modelMessages,
        abortSignal,
        runtimeContext,
        experimental_steering: steering,
        experimental_transform: resolveStreamingTransform(),
        // Usage, then the citation check: an answer whose quotes are not on their pages
        // gets one step to fix them, in this run (run-citation-check.ts). The SDK awaits
        // this before it decides whether the run goes on.
        onStepEnd: chainStepEnd(
          tracker.onStepEnd,
          checkCitationsOnce(steering, runtimeContext.activeDocPath, abortSignal, { ...history, swept }),
        ),
        // A deadline and the Stop button both abort the run; only the reason
        // tells them apart. See `noteRunTimedOut` (also wired in `createDocAgent`
        // constructor because `ToolLoopAgent.stream()` overrides call-site `onAbort`).
        onAbort: ({ reason }: { reason?: unknown }) => {
          if (isTimeoutReason(reason)) noteRunTimedOut();
        },
      } as Parameters<Agent<CALL_OPTIONS, TOOLS, RUNTIME_CONTEXT>["stream"]>[0]);

      const uiStream = toUIMessageStream({
        stream: result.stream,
        tools: agent.tools,
        originalMessages: validatedMessages,
        onError: this.onError,
        messageMetadata: tracker.messageMetadata,
      });

      return whenStreamEnds(uiStream, () => {
        closeRunSteering(steering);
        clearAgentRunAbortSignal(abortSignal);
      });
    } catch (error) {
      closeRunSteering(steering);
      clearAgentRunAbortSignal(abortSignal);
      throw error;
    }
  }

  async reconnectToStream(
    _options: Parameters<ChatTransport<PageWiseUIMessage>["reconnectToStream"]>[0],
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    return null;
  }
}

/** `stream` as it is, calling `done` once when it ends — read to the end, failed, or cancelled. */
export function whenStreamEnds<T>(stream: ReadableStream<T>, done: () => void): ReadableStream<T> {
  let ended = false;
  const end = () => {
    if (!ended) (ended = true), done();
  };
  const reader = stream.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const { done: finished, value } = await reader.read();
        if (finished) {
          end();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        end();
        controller.error(error);
      }
    },
    cancel(reason) {
      end();
      return reader.cancel(reason);
    },
  });
}

function chainStepEnd<S>(...hooks: Array<((step: S) => unknown) | undefined>): (step: S) => Promise<void> {
  return async (step) => {
    for (const hook of hooks) await hook?.(step);
  };
}

/**
 * The step hook that checks a finished answer's citations. A step with tool
 * calls is not an answer yet. Every answer step of the run is checked — the
 * answer to a steer that comes after a clean one included — but a run gets at
 * most one correction: once one has been queued, nothing more is checked.
 * Aborted runs never mutate the next run's global steering state (41.0).
 */
export function checkCitationsOnce(
  steering: { queue: (message: string, options?: { id?: string }) => unknown },
  path: string | null,
  abortSignal?: AbortSignal,
  history: string | RunHistory = "",
): (step: { text?: string; content?: ReadonlyArray<unknown>; toolCalls?: ReadonlyArray<unknown>; toolResults?: ReadonlyArray<unknown> }) => Promise<void> {
  takeCitationMoves(); // none of an earlier run's
  let citationsRepaired = false;
  let missingNudged = false;
  /** The sentences it was asked to quote for. */
  let askedFor: string[] = [];
  let lastChecked: string | undefined;
  const asked = typeof history === "string" ? { ...NO_HISTORY, question: history } : history;
  const { question } = asked;
  const actions = runActions(path, asked);
  const { read, whole } = actions;
  const searched: string[] = [];
  let actionNudged = false;
  /** The answer, while the model is asked whether something was to be done beside it (60.0): what it replies is no answer. */
  let standing: string | null = null;
  /** All that was written since the reader last spoke, for what it says was done. */
  let claimed = "";
  /** How much of what the reader said since has been counted. */
  let heardOf = 0;
  /** An answer that cites a page found something to mark or record, whatever else it says is not there. */
  let citedPage = false;
  /** The answer says something is not in the document: worth as much as was read of it, whatever was asked (60.0). */
  let denies = false;
  /** The last look for something in the document found none of it. */
  let inVain = false;
  noteNotDone([]);
  noteClosestPassage(null);
  /** The reading of every page before the answer. It was for what was asked then: not for what the reader says since. */
  let swept = asked.swept;
  const seenPages = () => new Set([...openingPages(), ...asked.readBefore, ...(swept?.pages ?? []), ...read]);
  noteCoverage(asked.swept?.kept.coverage ?? null);
  noteReadOn(asked.swept?.kept.readOn ?? null);
  /** The quotes of an answer, put right or sent back to be: the answer as it then stands, or null where its step has had its say. */
  const checked = async (path: string, written: string): Promise<string | null> => {
    const { docCache } = await import("./doc-cache");
    const { absencesIn, citationProblems, citationCheckMessage, quotesThatHold, CITATION_CHECK_ID } = await import("./run-citation-check");
    if (abortSignal?.aborted) return null;
    const totalPages = docCache.get(path)?.totalPages ?? 0;
    // Quotes for the sentences that had none (59.0): those that hold are put to them when the answer settles, and that is all.
    const quotes = askedFor.length > 0 ? await quotesThatHold(path, totalPages, askedFor, written).catch(() => null) : null;
    if (abortSignal?.aborted) return null;
    if (quotes) {
      noteCitationMoves(quotes);
      return null;
    }
    let answer = written;
    // A whole page copied out, and citations in the wrong brackets, are put right here too (50.0).
    if (/[[【（(]\s*(?:p|第)/i.test(answer) || answer.length >= 400) {
      const { bracketCitations, pageDumps } = await import("./page-dump");
      if (abortSignal?.aborted) return null;
      const brackets = bracketCitations(answer);
      const dumps = pageDumps(applyCitationMoves(answer, brackets), docCache.getPages(path), question);
      noteCitationMoves([...brackets, ...dumps]);
      answer = applyCitationMoves(answer, [...brackets, ...dumps]);
    }
    // A quote that is right with its page number wrong is put right here, on every answer step, and
    // costs the run nothing (48.0); what is still wrong after that goes to the model, once.
    if (answer.includes("〔")) {
      const { citationMoves } = await import("./citation-moves");
      const moves = await citationMoves(path, totalPages, answer).catch(() => []);
      if (abortSignal?.aborted) return null;
      noteCitationMoves(moves);
      answer = applyCitationMoves(answer, moves);
    }
    // The lines that answer a correction are not the answer: what it was found for stands.
    if (!citationsRepaired && !actionNudged) {
      // In whatever words it is said, an answer that looked, found nothing and cites nothing is one (61.0).
      denies = absencesIn(answer).length > 0 || (inVain && !answer.includes("〔"));
      const { closestPassage } = await import("./closest-passage");
      noteClosestPassage(actions.topic() ? closestPassage(docCache.getPages(path), actions.topic(), answer) : null);
    }
    // All of it was read first: how much that was is known, whatever the answer says (62.0).
    if (!swept && (denies || asked.swept)) {
      const seen = seenPages();
      // A blank page has nothing to read: one that was looked at and had no words, not a scan still to be recognised.
      const [{ cachedOcrPage }, { MIN_INDEX_CHARS }] = await Promise.all([import("./ocr/ocr-service"), import("./page-text-merge")]);
      const looked = (page: number) => (cachedOcrPage(path, page)?.text.trim().length ?? Infinity) < MIN_INDEX_CHARS;
      const blank = docCache.getPages(path).filter((p) => !p.text.trim() && !seen.has(p.page) && looked(p.page)).length;
      const some = seen.size + blank < totalPages;
      noteCoverage(some ? { read: seen.size, of: totalPages } : null);
      if (some) {
        const { tokensToRead } = await import("./read-sweep");
        // What was read for another question was not read for this one.
        const done = new Set([...openingPages(), ...whole]);
        const identity = docCache.get(path)?.identity;
        noteReadOn({ tokens: tokensToRead(path, totalPages, done, question), whole: compressPageRanges([...done]), ...(identity ? { identity } : {}) });
      }
    } else if (!swept) noteCoverage(null);
    if (!citationsRepaired && answer.includes("〔")) {
      const problems = await citationProblems(path, totalPages, answer, abortSignal).catch(() => []);
      if (abortSignal?.aborted || citationsRepaired) return null;
      if (problems.length > 0) {
        citationsRepaired = true;
        // Room to read the pages and answer, even when this answer used the run's last step.
        grantCorrectionSteps(CORRECTION_STEPS);
        const note = citationCheckMessage(problems);
        noteRunNote(note);
        void steering.queue(note, { id: `${CITATION_CHECK_ID}:${Date.now()}` });
        return null;
      }
    }
    return answer;
  };
  return async (step) => {
    for (const result of step.toolResults ?? []) {
      for (const page of pagesOf(result)) read.add(page);
      const { toolName, output, input } = result as { toolName?: string; output?: unknown; input?: unknown };
      if (toolName === "read") for (const page of wholePages(output, input)) whole.add(page);
      inVain = foundNothing(result);
    }
    const heard = heardSteers();
    for (const words of heard.slice(heardOf)) {
      const topic = actions.topic();
      actions.hear(words);
      if (swept && actions.topic() !== topic) {
        swept = undefined;
        noteCoverage(null);
        noteReadOn(null);
      }
      [actionNudged, standing, claimed] = [false, null, ""];
    }
    heardOf = heard.length;
    actions.step(step);
    for (const call of step.toolCalls ?? []) searched.push(...queriesOf(call));
    const written = answerOfStep(step);
    claimed += `\n${written}`;
    noteNotDone(actions.notDone(claimed));
    if (!path || abortSignal?.aborted || (step.toolCalls?.length ?? 0) > 0 || (!written.trim() && standing === null)) return;
    // The reader has spoken since: this answer ended for it, and the next one is what they get (58.0).
    if (waitingSteer().length > 0) return;
    citedPage ||= /〔\s*p/i.test(written);
    if (standing === null && written === lastChecked) return;
    lastChecked = written;
    // Nothing was to be done: the answer goes on through its checks from where it was.
    const answer = standing !== null && !actions.acted() ? standing : await checked(path, written);
    standing = null;
    if (answer === null) return;
    const { docCache } = await import("./doc-cache");
    const { isGeneralAnswer, missingCitationsMessage, saysNotInDocument, uncitedSentences, CITATION_MISSING_ID, CITATION_UNREAD_ID } = await import("./run-citation-check");
    if (abortSignal?.aborted) return;
    const totalPages = docCache.get(path)?.totalPages ?? 0;
    const mayAsk = actions.mayAsk();
    if (mayAsk.length > 0) {
      // What was asked for is a mark or an entry, and it is there: words about it need no quotes of their own.
      if (actions.acted()) return;
      // The words may ask for something, and nothing was done: the model is asked, once, whether they did (58.0, 60.0).
      const nothingThere = !citedPage && !mayAsk.includes("undo") && !mayAsk.includes("export") && (hasNotInDocumentMark(answer) || saysNotInDocument(answer));
      // "I found none to mark" is the model's word for it, and the reader sees that nothing was (61.0); 〔—〕 is a statement about the document, which has been checked as one.
      if (nothingThere) noteNotDone(actions.notDone(claimed, hasNotInDocumentMark(answer)));
      if (!nothingThere && !actionNudged && waitingSteer().length === 0) {
        actionNudged = true;
        standing = answer;
        grantCorrectionSteps(CORRECTION_STEPS);
        noteRunNote(ACTION_NOTE);
        void steering.queue(ACTION_NOTE, { id: `${ACTION_CHECK_ID}:${Date.now()}` });
        return;
      }
    }
    // By what the reader said last, and what the whole conversation has read (60.0): "and the second one?" points to no page.
    const topic = actions.topic();
    if (!missingNudged && !citationsRepaired && topic) {
      const { stopsShort, unreadPagesFor, unreadPagesMessage } = await import("./unread-pages");
      const seen = seenPages();
      const unread = stopsShort(answer) ? unreadPagesFor(path, topic, seen) : [];
      // Asked in one language of a document in another, and never searched in the document's (52.0).
      const { otherLanguage, otherLanguageMessage } = await import("./query-language");
      const pages = docCache.getPages(path);
      const language = unread.length === 0 && stopsShort(answer) && seen.size < pages.length ? otherLanguage(topic, pages) : null;
      const untried = language && searched.every((q) => otherLanguage(q, pages)) ? language : null;
      if (abortSignal?.aborted) return;
      if (unread.length > 0 || untried) {
        missingNudged = true;
        grantCorrectionSteps(CORRECTION_STEPS);
        const note = untried ? otherLanguageMessage(untried) : unreadPagesMessage(unread, seen, totalPages);
        noteRunNote(note);
        void steering.queue(note, { id: `${CITATION_UNREAD_ID}:${Date.now()}` });
        return;
      }
    }
    // A greeting, or a question the document has nothing to do with, is not asked for citations (51.0).
    const general = () => read.size === 0 && !answer.includes("〔") && isGeneralAnswer(topic || question, answer, docCache.getPages(path));
    const uncited = missingNudged || citationsRepaired ? [] : uncitedSentences(answer);
    if (uncited.length > 0 && !general()) {
      askedFor = uncited;
      // Two-stage repair (42.0): nudging for missing citations does NOT burn
      // `citationsRepaired`, so newly added citations are still verified on the next step.
      missingNudged = true;
      grantCorrectionSteps(CORRECTION_STEPS);
      const note = missingCitationsMessage(askedFor);
      noteRunNote(note);
      void steering.queue(note, { id: `${CITATION_MISSING_ID}:${Date.now()}` });
    }
  };
}

export type { PageWiseMessageMetadata };

/** The pages a `read` or `look` result carries. */
function pagesOf(result: unknown): number[] {
  const { toolName, output } = (result ?? {}) as { toolName?: string; output?: { page?: number; pages?: Array<{ page?: number }> } };
  if (toolName === "look") return output?.page ? [output.page] : [];
  return toolName === "read" && Array.isArray(output?.pages) ? output.pages.flatMap((p) => p?.page ?? []) : [];
}

/** A search of the document with no hit. */
function foundNothing(result: unknown): boolean {
  const { toolName, output } = (result ?? {}) as { toolName?: string; output?: { hits?: unknown } };
  return toolName === "search" && Array.isArray(output?.hits) && output.hits.length === 0;
}

/** What a `search` call looked for. */
function queriesOf(call: unknown): string[] {
  const { toolName, input } = (call ?? {}) as { toolName?: string; input?: { query?: unknown; queries?: unknown } };
  if (toolName !== "search") return [];
  return [input?.query, ...(Array.isArray(input?.queries) ? input.queries : [])].filter((q): q is string => typeof q === "string");
}
