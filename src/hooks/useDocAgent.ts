import { stripEchoFromParts } from "../lib/context-echo";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { thinkingApart, transcriptOf } from "../lib/stray-thinking";
import { fixCitations, isCitationCheckMessage } from "../lib/run-citation-check";
import { applyCitationMoves } from "../lib/answer-markdown";
import { takeCitationMoves } from "../lib/citation-fixes";
import { useChat } from "@ai-sdk/react";
import type { ChatStatus } from "ai";
import { beginAgentMessage, rollbackAgentMessage, type AgentMessageContext } from "../lib/agent-view-context";
import { splitQuote, withQuote } from "../lib/quoted-draft";
import { carriesPassage, cutQuote } from "../lib/quote-cut";
import { clearRunReaderSelection, setRunReaderSelection } from "../lib/active-selection";
import type { createDocAgent } from "../lib/agent";
import { liveActivity } from "../lib/tool-steps-summary";
import { modelWait, modelWaitLine, subscribeModelWait } from "../lib/model-wait";
import { formatAgentError, isRefusedRequest } from "../lib/llm-errors";
import {
  extractUserText,
  findLastMessage,
  sanitizeMessagesForChat,
  stripStaleScreenshotParts,
  stripUserFileParts,
} from "../lib/messages-utils";
import { getPageWiseMetadata, reachedItsEnd, type AskedAt, type PageWiseUIMessage } from "../lib/message-metadata";
import { PagewiseChatTransport } from "../lib/pagewise-chat-transport";
import { clearAgentRunAbortSignal, consumeRunTimedOut } from "../lib/agent-abort";
import {
  resumableAnswer,
  pruneToolOutputsForHistory,
  sanitizeDanglingToolParts,
} from "../lib/prune-chat-history";
import { loadModelConfig } from "../model/store";
import { keyStateKnown, refreshKeyState } from "../model/keys";
import { useI18n } from "../i18n";
import { waitForStreamIdle } from "../lib/agent-stream-idle";
import { steerRun as steerOpenRun } from "../lib/agent-steering";

export interface SendDocumentMessageOptions {
  text: string;
  path: string;
  docName: string;
  docKind: "pdf" | "image";
  viewingPage: number;
  totalPages: number;
  /** The question is in the transcript from here on: a failure is retried there, not typed again. */
  onAsked?: () => void;
}

export type RegenerateDocumentMessageOptions = Omit<SendDocumentMessageOptions, "text" | "onAsked">;

/**
 * `useDocAgent`, grouped: the transcript, the run, the history.
 *
 * `run.steer` returns false when the run will not take a correction;
 * `run.reset` clears everything a document switch must not carry over.
 */
export interface DocAgent {
  messages: {
    list: PageWiseUIMessage[];
    set: ReturnType<typeof useChat<PageWiseUIMessage>>["setMessages"];
    /** Stop whatever is running and empty the conversation. */
    clear: () => void;
  };
  run: {
    status: ChatStatus;
    error: Error | undefined;
    errorMessage: string | undefined;
    /** The activity line while the run is working, already translated. */
    progress: string | null;
    /**
     * True while a send is being prepared, or a stream is open, as of this
     * render. Rendering reads this and never `isBusy()`: the compiler keeps a
     * call's result until a value it can see changes, so a run stopped before
     * its first word left the panel "thinking" for good (49.0).
     */
    busy: boolean;
    /** The same, as of now: for a handler or a wait. */
    isBusy: () => boolean;
    /** Whether a question is being asked again, its old answer and the turns after it out of the transcript (53.0). */
    isReplacing: () => boolean;
    send: (opts: SendDocumentMessageOptions) => Promise<boolean>;
    edit: (messageId: string, opts: SendDocumentMessageOptions) => Promise<boolean>;
    regenerate: (opts: RegenerateDocumentMessageOptions) => Promise<boolean>;
    /** After a failure: goes on from what the failed answer had read, or asks again when it had read nothing. */
    retry: (opts: RegenerateDocumentMessageOptions) => Promise<boolean>;
    stop: () => void;
    steer: (text: string) => boolean;
    waitForIdle: () => Promise<boolean>;
    clearError: () => void;
    reset: () => void;
    abort: () => void;
  };
  history: {
    settling: boolean;
    chatId: string;
  };
}

type DocAgentInstance = ReturnType<typeof createDocAgent>;

/** The reader's mid-run words recorded in the answers after `userId`, in order. */
export function steeringSaidAfter(messages: readonly PageWiseUIMessage[], userId: string): string[] {
  const at = messages.findIndex((m) => m.id === userId);
  if (at < 0) return [];
  const out: string[] = [];
  for (const m of messages.slice(at + 1)) {
    if (m.role !== "assistant") continue;
    for (const part of m.parts) {
      if (part.type !== "steering-message" || isCitationCheckMessage(part.id)) continue;
      const said = part.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ").trim();
      if (said) out.push(said);
    }
  }
  return out;
}

/** A question whose passage is cut to what the model has room for, where it was not already: what is sent is what is shown. */
function fitQuestion(text: string, contextTokens: number | undefined): string {
  const { quote, rest } = splitQuote(text);
  return quote ? withQuote(cutQuote(quote, contextTokens), rest) : text;
}

let sharedAgentPromise: Promise<DocAgentInstance> | null = null;

function loadDocAgent(): Promise<DocAgentInstance> {
  sharedAgentPromise ??= import("../lib/agent")
    .then(({ createDocAgent: build }) => build())
    .catch((err) => {
      sharedAgentPromise = null;
      throw err;
    });
  return sharedAgentPromise;
}

/** Silently warm the 600 KB AI/Zod runtime when the user focuses the composer. */
export function warmDocAgentInIdle(): void {
  if (sharedAgentPromise || typeof window === "undefined") return;
  const run = () => {
    void loadDocAgent().catch(() => {});
  };
  if ("requestIdleCallback" in window && typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run, { timeout: 120 });
  } else {
    setTimeout(run, 16);
  }
}

function createTransport(
  getAgent: () => Promise<DocAgentInstance>,
  onError: (error: unknown) => string,
) {
  return new PagewiseChatTransport({
    getAgent,
    onError,
    resolveModelLabel: async () => (await loadModelConfig()).roles.assistant?.model.trim() ?? "",
    resolveImagesAllowed: async () => {
      const { ensureRole } = await import("../model/roles");
      return (await ensureRole("assistant"))?.capabilities.vision === true;
    },
    resolveContextTokens: async () => {
      const { ensureRole } = await import("../model/roles");
      return (await ensureRole("assistant"))?.capabilities.contextTokens;
    },
    resolveKeepsReasoning: async () => {
      const [{ ensureRole }, { isDeepseek }] = await Promise.all([import("../model/roles"), import("../model/registry")]);
      const role = await ensureRole("assistant");
      return !!role && isDeepseek(role.connection, role.model);
    },
  });
}

export function useDocAgent(chatId: string | null = null) {
  // Opted out of the React Compiler, on purpose and in the open (42.x). The
  // hook is the session's send/stream state machine: its async sends use
  // `try`/`finally`, `throw` inside `try` and a dynamic `import()`, none of
  // which the compiler lowers yet, and its stable callbacks read the latest
  // run through refs by design. It renders once per run-state change, not per
  // frame, so memoizing it buys nothing a rewrite would be worth; the
  // directive keeps it from reporting 28 bail-outs on every build.
  "use no memo";
  const { t } = useI18n();

  const formatErrorRef = useRef<(error: unknown) => string>((error) =>
    formatAgentError(error),
  );
  // The transport words a stream error once, in the language of that moment, and
  // the SDK keeps only that text as chat.error. Remember what it was worded from,
  // so the notice can be worded again after a language switch.
  const streamErrorRef = useRef<{ raw: unknown; worded: string } | null>(null);
  formatErrorRef.current = (error) => {
    const worded = formatAgentError(error, t);
    streamErrorRef.current = { raw: error, worded };
    return worded;
  };
  // Progress data parts carry an i18n key; translate with the current locale.
  // Read through a ref so the onData closure never holds a stale `t`.
  const tRef = useRef(t);
  tRef.current = t;

  const transportRef = useRef<ReturnType<typeof createTransport> | null>(null);
  const agentGenRef = useRef(0);
  const streamAgentGenRef = useRef(0);
  if (transportRef.current === null) {
    transportRef.current = createTransport(
      loadDocAgent,
      (error) => formatErrorRef.current(error),
    );
  }

  const setMessagesRef = useRef<
    ReturnType<typeof useChat<PageWiseUIMessage>>["setMessages"] | null
  >(null);
  const messagesRef = useRef<PageWiseUIMessage[]>([]);

  const resolvedChatId = chatId ?? "pagewise-local";
  const pruneChatIdRef = useRef(resolvedChatId);
  const pruneTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pruneInnerTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  pruneChatIdRef.current = resolvedChatId;
  const pendingSendErrorRef = useRef<Error | undefined>(undefined);
  const timedOutRef = useRef(false);
  const stoppedRef = useRef(false);
  const replacingRef = useRef(false);
  const putBackAtRef = useRef(0);
  /** The last answer when a question was sent: Retry goes on from a later one, and asks afresh over this one. */
  const answerBeforeRef = useRef<string | undefined>(undefined);

  /** The answer that finished and has not had its second reading (50.0), as it is kept, and the document it is about. */
  const toReadAgainRef = useRef<PageWiseUIMessage | null>(null);
  const askedOfRef = useRef<{ path: string; totalPages: number }>({ path: "", totalPages: 0 });
  const readAgainAbortRef = useRef<AbortController | null>(null);

  const chat = useChat<PageWiseUIMessage>({
    id: resolvedChatId,
    transport: transportRef.current,
    // A stream delivers chunks faster than a screen can show them, and every
    // chunk re-rendered the whole transcript — re-parsing the Markdown of every
    // message. One update per frame is all a reader can see anyway.
    experimental_throttle: 50,
    onError: (error) => {
      pendingSendErrorRef.current = error;
      if (import.meta.env.DEV) {
        console.error("[PageWise agent]", error);
      }
    },
    onFinish: ({ message, isAbort, isError }) => {
      if (streamAgentGenRef.current !== agentGenRef.current) return;

      clearRunReaderSelection();
      if (!isError) pendingSendErrorRef.current = undefined;

      // A deadline aborts inside the run: the stream then closes normally, so `isAbort` is false (v31.4).
      const timedOut = consumeRunTimedOut();
      timedOutRef.current = timedOut;
      stoppedRef.current = isAbort;
      if (timedOut) setSendError(Object.assign(new Error(tRef.current("agent.timedOut")), { i18nKey: "agent.timedOut" }));
      // The run's own citation corrections, moved onto the sentences they correct
      // (38.0) — when the reader stopped it, a deadline, an error or the token limit did too (39.0, 48.0), with a
      // last line still being written dropped, not applied half-written.
      const finished = !isAbort && !timedOut;
      const whole = finished && !isError && reachedItsEnd(message);
      // A run that failed part-way sends no reason: the half answer would read as a whole one later (58.0).
      const broke = (isError || timedOut) && message.parts.some((p) => p.type === "text" && p.text.trim());
      // Page numbers put right first (48.0): the corrections name the citations as they read then.
      const moves = takeCitationMoves();
      let kept = message;
      setMessagesRef.current?.((prev) => {
        const settled = prev
          .filter((m) => finished || !(m.id === message.id && m.parts.length === 0))
          .map((m) => {
            if (m.id !== message.id) return m;
            const existing = getPageWiseMetadata(m) ?? {};
            const hasCitationCheck = m.parts.some(
              (p) => p.type === "steering-message" && isCitationCheckMessage((p as { id?: string }).id ?? ""),
            );
            type Part = (typeof m.parts)[number] & { text?: string; id?: string };
            const placed = moves.length === 0
              ? (thinkingApart(m.parts) as Part[])
              : (thinkingApart(m.parts) as Part[]).map((p) => (p.type === "text" && p.text ? { ...p, text: applyCitationMoves(p.text, moves) } : p));
            const fixed = fixCitations(placed, { finished: whole });
            const touched = fixed.parts.length !== m.parts.length || fixed.parts.some((p, i) => p !== m.parts[i]);
            // What the model copied out of its instructions and tool results goes (48.0), after the
            // corrections are placed: what is kept, exported and sent back is what the reader saw.
            const parts = stripEchoFromParts(
              fixed.parts,
              (p) => p.type === "steering-message" && isCitationCheckMessage(p.id ?? ""),
            );
            const rewritten = touched || parts !== fixed.parts;
            if (!rewritten && !hasCitationCheck && !broke && existing.finishedAt != null) return m;
            const metadata = {
              ...existing,
              ...(existing.finishedAt == null ? { finishedAt: Date.now() } : {}),
              ...(broke && !hasCitationCheck ? { finishReason: "error" } : {}),
              ...(hasCitationCheck || touched
                ? {
                    citationFixesApplied: fixed.corrected,
                    ...(fixed.removed > 0 ? { citationRemoved: fixed.removed } : {}),
                    ...(fixed.rewritten ? { citationRewritten: true } : {}),
                  }
                : {}),
            };
            return { ...m, ...(rewritten ? { parts: parts as typeof m.parts } : {}), metadata };
          });
        kept = settled.find((m) => m.id === message.id) ?? kept;
        return settled;
      });

      if (whole && message.role === "assistant") toReadAgainRef.current = kept;
    },
  });
  setMessagesRef.current = chat.setMessages;
  // Thinking a server sent as the answer is thinking for every reader of the transcript (57.0).
  const transcript = transcriptOf(chat.messages);
  messagesRef.current = transcript;

  useEffect(() => {
    if (chat.status !== "ready") return;
    const finished = toReadAgainRef.current;
    toReadAgainRef.current = null;
    if (!finished && !chat.messages.some((m) => getPageWiseMetadata(m)?.secondReading)) return;
    const controller = finished ? new AbortController() : null;
    if (controller) readAgainAbortRef.current = controller;
    void import("../lib/second-reading").then((m) =>
      m.readAnswersAgain({
        // The messages of this render can still be those from before the answer's page numbers and
        // corrections were put in: what they say is not what is shown, and was read in its place (56.0).
        messages: finished ? chat.messages.map((x) => (x.id === finished.id ? finished : x)) : chat.messages,
        finished: finished?.id ?? null,
        ...askedOfRef.current,
        signal: controller?.signal ?? new AbortController().signal,
        save: (id, kept) =>
          setMessagesRef.current?.((prev) =>
            prev.map((x) => (x.id === id ? { ...x, metadata: { ...getPageWiseMetadata(x), ...kept } } : x)),
          ),
      }),
    );
  }, [chat.messages, chat.status]);

  const prevStatusRef = useRef(chat.status);
  const sendingRef = useRef(false);
  const [sendPhase, setSendPhase] = useState(false);
  const sendGenRef = useRef(0);
  /** True from handing the question to useChat until that send settles: Stop must reach the
   *  chat even when the render the button belongs to still shows status "ready". */
  const handedToChatRef = useRef(false);
  const pendingSendContextRef = useRef<AgentMessageContext | null>(null);
  const isAgentBusyRef = useRef<() => boolean>(() => false);
  const [historySettling, setHistorySettling] = useState(false);

  const abortPendingSend = useCallback(() => {
    if (!sendingRef.current) return;
    sendGenRef.current += 1;
    sendingRef.current = false;
    setSendPhase(false);
    const ctx = pendingSendContextRef.current;
    pendingSendContextRef.current = null;
    if (ctx) rollbackAgentMessage(ctx);
  }, []);

  const busy = sendPhase || chat.status === "streaming" || chat.status === "submitted";
  isAgentBusyRef.current = () => busy || sendingRef.current;

  useEffect(() => {
    agentGenRef.current += 1;
    sendGenRef.current += 1;
    sendingRef.current = false;
    setSendPhase(false);
    setHistorySettling(false);
    pendingSendContextRef.current = null;
    clearAgentRunAbortSignal();
    chat.stop();
  }, [resolvedChatId, chat.stop]);

  useEffect(() => {
    const wasBusy =
      prevStatusRef.current === "streaming" || prevStatusRef.current === "submitted";
    prevStatusRef.current = chat.status;

    if (wasBusy && (chat.status === "ready" || chat.status === "error")) {
      // What a failed run had read stays whole until the next question: Retry goes on from it (53.0).
      if (chat.status === "error" || timedOutRef.current) return;
      const prunedPreview = pruneToolOutputsForHistory(messagesRef.current);
      if (prunedPreview === messagesRef.current) {
        setHistorySettling((prev) => (prev ? false : prev));
        return;
      }
      setHistorySettling(true);
      const pruneForChatId = resolvedChatId;
      if (pruneTimeoutRef.current != null) {
        window.clearTimeout(pruneTimeoutRef.current);
      }
      pruneTimeoutRef.current = window.setTimeout(() => {
        pruneTimeoutRef.current = null;
        if (pruneChatIdRef.current !== pruneForChatId) {
          setHistorySettling(false);
          return;
        }
        chat.setMessages((prev) => pruneToolOutputsForHistory(prev) as typeof prev);
        if (pruneInnerTimeoutRef.current != null) {
          window.clearTimeout(pruneInnerTimeoutRef.current);
        }
        pruneInnerTimeoutRef.current = window.setTimeout(() => {
          pruneInnerTimeoutRef.current = null;
          setHistorySettling(false);
        }, 300);
      }, 0);
      return () => {
        if (pruneTimeoutRef.current != null) {
          window.clearTimeout(pruneTimeoutRef.current);
          pruneTimeoutRef.current = null;
        }
        if (pruneInnerTimeoutRef.current != null) {
          window.clearTimeout(pruneInnerTimeoutRef.current);
          pruneInnerTimeoutRef.current = null;
        }
        setHistorySettling(false);
      };
    }
    return undefined;
  }, [chat.status, chat.setMessages, resolvedChatId]);

  const [sendError, setSendError] = useState<Error | undefined>();

  // This send's own failure. `chat.error` as rendered can still be the one before it, which read
  // a retry that worked as failed (51.0).
  const readSendError = useCallback(() => pendingSendErrorRef.current, []);

  const clearSendError = useCallback(() => {
    pendingSendErrorRef.current = undefined;
    chat.clearError();
  }, [chat.clearError]);

  /** The assistant's window, as of the last question. */
  const windowRef = useRef<number | undefined>(undefined);

  const prepareForAgentSend = useCallback(async (resumed?: PageWiseUIMessage): Promise<boolean> => {
    const sendGen = sendGenRef.current;
    const agentGen = agentGenRef.current;
    const chatIdAtStart = resolvedChatId;
    const [config, { ensureRole, assistantBlock }] = await Promise.all([loadModelConfig(), import("../model/roles")]);
    const assistant = await ensureRole("assistant");
    if (assistant && !keyStateKnown(assistant.connection)) await refreshKeyState(assistant.connection);
    if (
      sendGen !== sendGenRef.current ||
      agentGen !== agentGenRef.current ||
      chatIdAtStart !== resolvedChatId
    ) {
      return false;
    }
    // Only block a send on hard errors (no model, no key). Whether the model takes
    // tools is a capability; when no source says, the provider's own error is shown.
    windowRef.current = assistant?.capabilities.contextTokens;
    const block = assistantBlock(config);
    if (block === "no-model") {
      setSendError(new Error(t("llm.modelRequired")));
      return false;
    }
    if (block === "no-key") {
      setSendError(new Error(t("llm.apiKeyRequired")));
      return false;
    }
    clearSendError();
    setSendError(undefined);
    if (
      sendGen !== sendGenRef.current ||
      agentGen !== agentGenRef.current ||
      chatIdAtStart !== resolvedChatId
    ) {
      return false;
    }
    chat.setMessages(
      (prev) =>
        sanitizeMessagesForChat(
          // All history screenshots are stale here — the current turn's is
          // added by sendMessage() — so keepLastUser=false.
          stripStaleScreenshotParts(
            stripUserFileParts(
              sanitizeDanglingToolParts(
                resumed ? [...pruneToolOutputsForHistory(prev.slice(0, -1)), resumed] : pruneToolOutputsForHistory(prev),
              ),
              assistant?.capabilities.vision === true,
            ),
            false,
          ),
        ) as typeof prev,
    );
    return true;
  }, [clearSendError, chat.setMessages, resolvedChatId, t]);

  /**
   * Hand the reader's words to the run that is already going (agent-steering.ts). The SDK
   * records them in the answer where the run took them; a note it does not take comes back
   * to the composer. Returns false when no run is open to take one.
   */
  const steerRun = useCallback((text: string): boolean => steerOpenRun(fitQuestion(text, windowRef.current)), []);

  /**
   * A question asked again takes the answer it had, and every turn after it, out of the
   * transcript before anything has come in their place. Only a whole new answer takes that place:
   * when the run fails (51.0), or is stopped, even after some words (53.0), they are put back.
   * Returns whether they were.
   */
  const putBack = useCallback(
    (before: PageWiseUIMessage[], failed: boolean): boolean => {
      if (pruneChatIdRef.current !== resolvedChatId) return false;
      let restored = false;
      chat.setMessages((prev) => {
        const last = prev[prev.length - 1];
        const answered =
          last?.role === "assistant" &&
          !before.some((m) => m.id === last.id) &&
          last.parts.some((p) => p.type === "text" && p.text.trim() !== "");
        restored = failed || !answered;
        return restored ? before : prev;
      });
      if (restored) putBackAtRef.current = Date.now();
      return restored;
    },
    [chat.setMessages, resolvedChatId],
  );

  const runAgentSend = useCallback(
    async (
      opts: SendDocumentMessageOptions,
      said: string,
      messageId: string | undefined,
      sendGen: number,
      /** The transcript before a question asked again; a new question has nothing to lose. */
      before?: PageWiseUIMessage[],
      /** The failed answer to go on from, in place of asking (53.0). */
      failedAnswer?: PageWiseUIMessage,
    ): Promise<boolean> => {
      const text = fitQuestion(said, windowRef.current);
      const ctx: AgentMessageContext = {
        path: opts.path,
        docName: opts.docName,
        viewingPage: opts.viewingPage,
        totalPages: opts.totalPages,
        userText: text,
      };
      // Asked again: about the words it was first asked about, unless others are selected now (52.0).
      const first = messageId ? (before ?? messagesRef.current).find((m) => m.id === messageId) : undefined;
      const askedFirst = first && getPageWiseMetadata(first)?.asked;
      // A passage taken off the question as it was edited is not what it is about any more (55.0).
      const about = askedFirst?.selection;
      const takenOff = !!about && carriesPassage(extractUserText(first!), about.text) && !carriesPassage(text, about.text);
      pendingSendContextRef.current = ctx;
      // A new question goes first: a local model answers one request at a time.
      readAgainAbortRef.current?.abort();
      askedOfRef.current = { path: opts.path, totalPages: opts.totalPages };
      beginAgentMessage(ctx);
      if (!ctx.selection && about && !takenOff) {
        ctx.selection = { ...about, path: opts.path };
        setRunReaderSelection(ctx.selection);
      }
      const { path: _path, ...selection } = ctx.selection ?? { path: "" };
      // The question holds the passage itself: enough of it here to know it by.
      if ("text" in selection && carriesPassage(text, selection.text)) selection.text = selection.text.slice(0, 200);
      const asked = { page: ctx.viewingPage, ...("kind" in selection ? { selection } : {}) } as AskedAt;
      streamAgentGenRef.current = agentGenRef.current;

      try {
        if (sendGen !== sendGenRef.current || streamAgentGenRef.current !== agentGenRef.current) {
          rollbackAgentMessage(ctx);
          return false;
        }
        clearSendError();
        handedToChatRef.current = true;
        timedOutRef.current = false;
        streamErrorRef.current = null;
        stoppedRef.current = false;
        replacingRef.current = before !== undefined;
        opts.onAsked?.();
        // `sendMessage` reports a failure through the chat's error, not by throwing.
        await (failedAnswer ? chat.sendMessage() : chat.sendMessage({ text, messageId, metadata: { asked } }));
        const failed = readSendError();
        if (failed) throw failed;
        return !(before && putBack(before, timedOutRef.current || stoppedRef.current));
      } catch (e) {
        if (before && handedToChatRef.current) putBack(before, true);
        // Failed again before it got any further: the words it had written come back.
        const kept = failedAnswer && resumableAnswer(failedAnswer);
        if (kept) {
          // The request itself refused, for its length say: sent again, it would be refused again.
          if (isRefusedRequest(streamErrorRef.current?.raw)) answerBeforeRef.current = kept.id;
          chat.setMessages((prev) =>
            prev.map((m) => (m.id === kept.id && m.parts.length <= kept.parts.length ? failedAnswer : m)),
          );
        }
        rollbackAgentMessage(ctx);
        const err = e instanceof Error ? e : new Error(String(e));
        setSendError(err);
        return false;
      } finally {
        handedToChatRef.current = false;
        replacingRef.current = false;
      }
    },
    [chat.sendMessage, chat.setMessages, readSendError, clearSendError, putBack],
  );

  const noteAnswerBefore = useCallback(() => {
    answerBeforeRef.current = findLastMessage(messagesRef.current, (m) => m.role === "assistant")?.id;
  }, []);

  const dispatchDocumentMessage = useCallback(
    async (opts: SendDocumentMessageOptions, messageId?: string): Promise<boolean> => {
      if (isAgentBusyRef.current()) return false;

      const before = messageId ? messagesRef.current : undefined;
      noteAnswerBefore();
      const sendGen = sendGenRef.current;
      sendingRef.current = true;
      setSendPhase(true);
      try {
        if (!(await prepareForAgentSend())) return false;
        if (sendGen !== sendGenRef.current) return false;
        return await runAgentSend(opts, opts.text, messageId, sendGen, before);
      } finally {
        if (sendGen === sendGenRef.current) {
          sendingRef.current = false;
          setSendPhase(false);
          pendingSendContextRef.current = null;
        }
      }
    },
    [prepareForAgentSend, runAgentSend, noteAnswerBefore],
  );

  const sendDocumentMessage = useCallback(
    (opts: SendDocumentMessageOptions) => dispatchDocumentMessage(opts),
    [dispatchDocumentMessage],
  );

  const editUserMessage = useCallback(
    (messageId: string, opts: SendDocumentMessageOptions) => dispatchDocumentMessage(opts, messageId),
    [dispatchDocumentMessage],
  );

  const regenerateDocumentMessage = useCallback(
    async (opts: RegenerateDocumentMessageOptions): Promise<boolean> => {
      if (isAgentBusyRef.current()) return false;

      const lastUser = findLastMessage(messagesRef.current, (m) => m.role === "user");
      if (!lastUser) return false;
      const asked = extractUserText(lastUser);
      if (!asked.trim()) return false;
      // What the reader said while the run worked lives in the answer being replaced (the SDK's
      // steering-message parts): it goes into the question asked again, or Regenerate would drop
      // the correction with the answer (Codex on #210).
      const said = steeringSaidAfter(messagesRef.current, lastUser.id);
      const text = said.length > 0 ? [asked, ...said].join("\n\n") : asked;

      // The page it was asked on, not the one read since: "this page" is that one (52.0).
      const sendOpts: SendDocumentMessageOptions = { ...opts, viewingPage: getPageWiseMetadata(lastUser)?.asked?.page ?? opts.viewingPage, text };
      const before = messagesRef.current;
      noteAnswerBefore();

      const sendGen = sendGenRef.current;
      sendingRef.current = true;
      setSendPhase(true);
      try {
        if (!(await prepareForAgentSend())) return false;
        if (sendGen !== sendGenRef.current) return false;

        chat.setMessages((prev) => {
          let lastUserIdx = -1;
          for (let i = prev.length - 1; i >= 0; i--) {
            if (prev[i]?.role === "user") {
              lastUserIdx = i;
              break;
            }
          }
          if (lastUserIdx < 0) return prev;
          const trimmed = prev.slice(0, lastUserIdx + 1);
          return trimmed.length === prev.length ? prev : trimmed;
        });

        pendingSendErrorRef.current = undefined;
        clearSendError();
        return await runAgentSend(sendOpts, text, lastUser.id, sendGen, before);
      } finally {
        if (sendGen === sendGenRef.current) {
          sendingRef.current = false;
          setSendPhase(false);
          pendingSendContextRef.current = null;
        }
      }
    },
    [chat.status, prepareForAgentSend, runAgentSend, clearSendError, chat.setMessages, noteAnswerBefore],
  );

  // Retry after a failure asked the question afresh: ten pages read, and paid for, were read again (53.0).
  const retryDocumentMessage = useCallback(
    async (opts: RegenerateDocumentMessageOptions): Promise<boolean> => {
      if (isAgentBusyRef.current()) return false;
      const failed = messagesRef.current.at(-1);
      const resumed = failed && failed.id !== answerBeforeRef.current ? resumableAnswer(failed) : null;
      const question = findLastMessage(messagesRef.current, (m) => m.role === "user");
      if (!failed || !resumed || !question) return regenerateDocumentMessage(opts);
      const text = extractUserText(question);
      const sendOpts = { ...opts, viewingPage: getPageWiseMetadata(question)?.asked?.page ?? opts.viewingPage, text };
      const sendGen = sendGenRef.current;
      sendingRef.current = true;
      setSendPhase(true);
      try {
        if (!(await prepareForAgentSend(resumed))) return false;
        if (sendGen !== sendGenRef.current) return false;
        return await runAgentSend(sendOpts, text, question.id, sendGen, undefined, failed);
      } finally {
        if (sendGen === sendGenRef.current) {
          sendingRef.current = false;
          setSendPhase(false);
          pendingSendContextRef.current = null;
        }
      }
    },
    [prepareForAgentSend, regenerateDocumentMessage, runAgentSend],
  );

  const clearChat = useCallback(() => {
    chat.stop();
    clearAgentRunAbortSignal();
    readAgainAbortRef.current?.abort();
    clearRunReaderSelection();
    chat.setMessages([]);
    chat.clearError();
    setSendError(undefined);
  }, [chat.stop, chat.setMessages, chat.clearError]);

  const activeError = chat.error ?? sendError;
  // Worded here, at render, in the current language: an error that arrives already
  // worded (stream error, timeout) is worded again from what it was made of.
  const errorMessage = useMemo(() => {
    if (!activeError) return undefined;
    const key = (activeError as Error & { i18nKey?: string }).i18nKey;
    if (key) return t(key);
    const stream = streamErrorRef.current;
    if (stream && activeError.message === stream.worded) return formatAgentError(stream.raw, t);
    return formatAgentError(activeError, t);
  }, [activeError, t]);

  // Nothing comes from the model: what it is waited for, said by the second (54.0).
  const wait = useSyncExternalStore(subscribeModelWait, modelWait);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!wait || !busy) return;
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [wait, busy]);
  const waitLine = busy ? modelWaitLine(wait, Date.now(), t) : null;

  // The step in flight, read from the answer being written: the one record of a run's work (v33).
  const progress = useMemo(() => {
    if (chat.status !== "streaming" && chat.status !== "submitted") return null;
    const last = transcript[transcript.length - 1];
    return liveActivity(last, t) ?? waitLine;
  }, [transcript, chat.status, t, waitLine]);

  // User-facing Stop: chat.stop() ends an active stream; before the stream
  // starts, abort the pending send instead (calling abortPendingSend mid-stream
  // would bump the send generation and leave sendPhase stuck).
  const stopAll = useCallback(() => {
    if (handedToChatRef.current || chat.status === "streaming" || chat.status === "submitted") {
      chat.stop();
    } else {
      abortPendingSend();
    }
  }, [chat.status, chat.stop, abortPendingSend]);

  const waitForStreamIdleFn = useCallback(async (): Promise<boolean> => {
    const idle = await waitForStreamIdle({
      isBusy: () => isAgentBusyRef.current(),
      stop: () => chat.stop(),
      abortPendingSend,
      forceReset: () => {
        agentGenRef.current += 1;
        chat.stop();
        clearAgentRunAbortSignal();
        sendingRef.current = false;
        setSendPhase(false);
          },
    });
    // The transcript put back reaches the screen, and what is saved from it, a throttle later.
    if (Date.now() - putBackAtRef.current < 150) await new Promise((r) => setTimeout(r, 150));
    return idle;
  }, [chat.stop, abortPendingSend]);

  return useMemo<DocAgent>(
    () => ({
      // The transcript, as the app writes and reads it.
      messages: {
        list: transcript,
        set: chat.setMessages,
        clear: clearChat,
      },
      // The run: sending, steering, stopping, and the state that describes it.
      run: {
        status: chat.status,
        error: activeError,
        errorMessage,
        progress,
        busy,
        isBusy: () => isAgentBusyRef.current(),
        isReplacing: () => replacingRef.current,
        send: sendDocumentMessage,
        edit: editUserMessage,
        regenerate: regenerateDocumentMessage,
        retry: retryDocumentMessage,
        stop: stopAll,
        steer: steerRun,
        waitForIdle: waitForStreamIdleFn,
        // The notice's ×: a provider error is held in three places, and all three go (v31.2).
        clearError: () => {
          clearSendError();
          setSendError(undefined);
        },
        reset: () => {
          agentGenRef.current += 1;
          abortPendingSend();
          sendGenRef.current += 1;
          if (pruneTimeoutRef.current != null) {
            window.clearTimeout(pruneTimeoutRef.current);
            pruneTimeoutRef.current = null;
          }
          if (pruneInnerTimeoutRef.current != null) {
            window.clearTimeout(pruneInnerTimeoutRef.current);
            pruneInnerTimeoutRef.current = null;
          }
          chat.stop();
          clearAgentRunAbortSignal();
          readAgainAbortRef.current?.abort();
          clearRunReaderSelection();
          chat.clearError();
          setSendError(undefined);
        },
        abort: abortPendingSend,
      },
      // How the transcript settles after a run, and which conversation it is.
      history: {
        settling: historySettling,
        chatId: resolvedChatId,
      },
    }),
    [
      transcript,
      chat.status,
      activeError,
      errorMessage,
      stopAll,
      chat.setMessages,
      clearSendError,
      clearChat,
      sendDocumentMessage,
      editUserMessage,
      regenerateDocumentMessage,
      retryDocumentMessage,
      progress,
      historySettling,
      resolvedChatId,
      abortPendingSend,
      waitForStreamIdleFn,
      busy,
    ],
  );
}
