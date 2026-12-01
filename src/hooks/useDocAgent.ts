import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import type { ChatStatus } from "ai";
import { beginAgentMessage, rollbackAgentMessage, type AgentMessageContext } from "../lib/agent-view-context";
import { clearRunReaderSelection } from "../lib/active-selection";
import { sendWithImageFallback } from "../lib/agent-send";
import type { createDocAgent } from "../lib/agent";
import { isAgentProgressDataPart } from "../lib/inject-progress-stream";
import { formatAgentError } from "../lib/llm-errors";
import { isAgentMultimodalModel } from "../lib/model-capabilities";
import {
  extractUserText,
  findLastMessage,
  sanitizeMessagesForChat,
  stripStaleScreenshotParts,
  stripUserFileParts,
} from "../lib/messages-utils";
import { getPageWiseMetadata, type PageWiseUIMessage } from "../lib/message-metadata";
import { PagewiseChatTransport } from "../lib/pagewise-chat-transport";
import { clearAgentRunAbortSignal, consumeRunTimedOut } from "../lib/agent-abort";
import {
  pruneToolOutputsForHistory,
  sanitizeDanglingToolParts,
} from "../lib/prune-chat-history";
import { loadSettings } from "../lib/settings";
import { useI18n } from "../i18n";
import { waitForStreamIdle } from "../lib/agent-stream-idle";
import { emitReclaimedSteer, reclaimUndeliveredNotes, steerCurrentRun } from "../lib/agent-steer";

export interface SendDocumentMessageOptions {
  text: string;
  path: string;
  docName: string;
  docKind: "pdf" | "image";
  viewingPage: number;
  totalPages: number;
  includeViewingPage: boolean;
  /** User opted this message into web search (OpenRouter native). */
  webSearch?: boolean;
}

export type RegenerateDocumentMessageOptions = Omit<SendDocumentMessageOptions, "text">;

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
    /** True while a send is being prepared, or a stream is open. */
    isBusy: () => boolean;
    send: (opts: SendDocumentMessageOptions) => Promise<boolean>;
    edit: (messageId: string, opts: SendDocumentMessageOptions) => Promise<boolean>;
    regenerate: (opts: RegenerateDocumentMessageOptions) => Promise<boolean>;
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
  onMessagesRepaired?: (messages: PageWiseUIMessage[]) => void,
) {
  return new PagewiseChatTransport({
    getAgent,
    onError,
    onMessagesRepaired,
    resolveModelLabel: async () => {
      const settings = await loadSettings();
      return settings.model?.trim() || settings.provider;
    },
    resolveProvider: async () => (await loadSettings()).provider,
  });
}

export function useDocAgent(chatId: string | null = null) {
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
      (repaired) => {
        if (streamAgentGenRef.current !== agentGenRef.current) return;
        setMessagesRef.current?.(repaired);
      },
    );
  }

  const setMessagesRef = useRef<
    ReturnType<typeof useChat<PageWiseUIMessage>>["setMessages"] | null
  >(null);
  const messagesRef = useRef<PageWiseUIMessage[]>([]);

  const [streamProgress, setStreamProgress] = useState<string | null>(null);
  const resolvedChatId = chatId ?? "pagewise-local";
  const pruneChatIdRef = useRef(resolvedChatId);
  const pruneTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pruneInnerTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  pruneChatIdRef.current = resolvedChatId;
  const pendingSendErrorRef = useRef<Error | undefined>(undefined);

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
    onData: (part) => {
      // Guard like onFinish/onMessagesRepaired: a buffered progress part
      // delivered after a document switch must not set a stale activity line
      // under the new chat.
      if (streamAgentGenRef.current !== agentGenRef.current) return;
      if (isAgentProgressDataPart(part)) {
        const { key, params, message } = part.data;
        const line = key ? tRef.current(key, params) : message;
        setStreamProgress(line || null);
      }
    },
    onFinish: ({ message, isAbort, isError }) => {
      if (streamAgentGenRef.current !== agentGenRef.current) return;

      clearRunReaderSelection();
      setStreamProgress((prev) => (prev === null ? prev : null));
      if (!isError) pendingSendErrorRef.current = undefined;

      // Reclaim any mid-run steer notes typed during the final synthesis step
      // (after the last `prepareStep` already ran) so they return to the
      // composer instead of vanishing silently into the previous bubble (28.0).
      const undelivered = reclaimUndeliveredNotes();
      if (undelivered.length > 0) {
        setMessagesRef.current?.((prev) => {
          for (let i = prev.length - 1; i >= 0; i -= 1) {
            if (prev[i]?.role !== "user") continue;
            const target = prev[i]!;
            const remaining = [...target.parts];
            for (let u = undelivered.length - 1; u >= 0; u -= 1) {
              const lastPart = remaining[remaining.length - 1];
              if (
                remaining.length > 1 &&
                lastPart?.type === "text" &&
                "text" in lastPart &&
                lastPart.text === undelivered[u]
              ) {
                remaining.pop();
              }
            }
            if (remaining.length === target.parts.length) return prev;
            const next = [...prev];
            next[i] = { ...target, parts: remaining } as typeof target;
            return next;
          }
          return prev;
        });
        emitReclaimedSteer(undelivered.join("\n"));
      }

      // A deadline aborts inside the run: the stream then closes normally, so `isAbort` is false (v31.4).
      const timedOut = consumeRunTimedOut();
      if (timedOut) setSendError(Object.assign(new Error(tRef.current("agent.timedOut")), { i18nKey: "agent.timedOut" }));
      const meta = getPageWiseMetadata(message);
      if (!isAbort && !timedOut && meta?.finishedAt == null) {
        setMessagesRef.current?.((prev) =>
          prev.map((m) => {
            if (m.id !== message.id) return m;
            const existing = getPageWiseMetadata(m) ?? {};
            return {
              ...m,
              metadata: { ...existing, finishedAt: Date.now() },
            };
          }),
        );
      } else if (isAbort || timedOut) {
        // Stopped by a deadline, not by the reader: said above, or a dead
        // connection looks like a run the reader cancelled themselves.
        setMessagesRef.current?.((prev) => {
          const next = prev
            .filter((m) => !(m.id === message.id && m.parts.length === 0))
            .map((m) => {
              if (m.id !== message.id) return m;
              const existing = getPageWiseMetadata(m) ?? {};
              if (existing.finishedAt != null) return m;
              return {
                ...m,
                metadata: { ...existing, finishedAt: Date.now() },
              };
            });
          return next;
        });
      }

      if (isAbort || message.role !== "assistant") return;
    },
  });
  setMessagesRef.current = chat.setMessages;
  messagesRef.current = chat.messages;

  const prevStatusRef = useRef(chat.status);
  const sendingRef = useRef(false);
  const [sendPhase, setSendPhase] = useState(false);
  const sendGenRef = useRef(0);
  /** True from handing the question to useChat until that send settles: Stop must reach the
   *  chat even when the render the button belongs to still shows status "ready". */
  const handedToChatRef = useRef(false);
  const pendingSendContextRef = useRef<AgentMessageContext | null>(null);
  const lastSendOptionsRef = useRef<{
    includeViewingPage: boolean;
    webSearch: boolean;
  } | null>(null);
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

  isAgentBusyRef.current = () =>
    sendPhase ||
    sendingRef.current ||
    chat.status === "streaming" ||
    chat.status === "submitted";

  useEffect(() => {
    agentGenRef.current += 1;
    sendGenRef.current += 1;
    sendingRef.current = false;
    setSendPhase(false);
    setHistorySettling(false);
    pendingSendContextRef.current = null;
    // The same clear `resetForDocumentSwitch` does, made a property of the
    // hook rather than of its callers: document A's "send the page screenshot"
    // and "use web search" must not apply to document B's Regenerate.
    lastSendOptionsRef.current = null;
    clearAgentRunAbortSignal();
    chat.stop();
  }, [resolvedChatId, chat.stop]);

  useEffect(() => {
    const wasBusy =
      prevStatusRef.current === "streaming" || prevStatusRef.current === "submitted";
    prevStatusRef.current = chat.status;

    if (wasBusy && (chat.status === "ready" || chat.status === "error")) {
      setStreamProgress((prev) => (prev === null ? prev : null));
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
  }, [chat.status, chat.setMessages, resolvedChatId]);

  const [sendError, setSendError] = useState<Error | undefined>();

  const readSendError = useCallback(
    () => pendingSendErrorRef.current ?? chat.error,
    [chat.error],
  );

  const clearSendError = useCallback(() => {
    pendingSendErrorRef.current = undefined;
    chat.clearError();
  }, [chat.clearError]);

  const prepareForAgentSend = useCallback(async (): Promise<boolean> => {
    const sendGen = sendGenRef.current;
    const agentGen = agentGenRef.current;
    const chatIdAtStart = resolvedChatId;
    const [settings, { validateModel, assertApiKeyForAgent }] = await Promise.all([
      loadSettings(),
      import("../lib/llm"),
    ]);
    if (
      sendGen !== sendGenRef.current ||
      agentGen !== agentGenRef.current ||
      chatIdAtStart !== resolvedChatId
    ) {
      return false;
    }
    // Only block a send on hard errors (missing model id / base URL). The
    // tool-capability check is a heuristic guess; the provider surfaces the
    // real error instead. Settings still warns via validateAgentModel.
    const modelError = validateModel(settings, t);
    if (modelError) {
      setSendError(new Error(modelError));
      return false;
    }
    try {
      assertApiKeyForAgent(settings, t);
    } catch (e) {
      setSendError(e instanceof Error ? e : new Error(String(e)));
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
              sanitizeDanglingToolParts(pruneToolOutputsForHistory(prev)),
              settings.provider,
            ),
            false,
          ),
        ) as typeof prev,
    );
    return true;
  }, [clearSendError, chat.setMessages, resolvedChatId, t]);

  const buildSendPayload = useCallback(
    async (opts: SendDocumentMessageOptions, text: string) => {
      if (opts.includeViewingPage) {
        const settings = await loadSettings();
        if (isAgentMultimodalModel(settings.provider, settings.model)) {
          const { capturePageFilePart } = await import("../lib/pdf");
          const file = await capturePageFilePart(opts.path, opts.viewingPage, opts.docKind);
          if (file) {
            return { text, files: [file] };
          }
        }
      }
      return { text };
    },
    [],
  );

  const rollbackOptimisticUser = useCallback(
    (messageId: string | undefined, fallbackText: string) => {
      chat.setMessages((prev) => {
        if (messageId) {
          const idx = prev.findIndex((m) => m.id === messageId);
          if (idx >= 0 && prev[idx]?.role === "user") {
            return [...prev.slice(0, idx), ...prev.slice(idx + 1)];
          }
        }
        // The failed attempt may already have added its (empty) answer row: it goes with the question (v31.4).
        let at = prev.length - 1;
        while (at >= 0 && prev[at]?.role === "assistant") at -= 1;
        const last = prev[at];
        if (last?.role !== "user" || at < prev.length - 2) return prev;
        if (extractUserText(last) !== fallbackText.trim()) return prev;
        return prev.slice(0, at);
      });
    },
    [chat.setMessages],
  );

  /**
   * Hand a correction to the run that is already going: the note goes into the
   * loop's next step (agent-steer) and into the transcript — without the second
   * the reader watches their words vanish. It lands as another text part on the
   * user turn that started the run, so it survives a reload. Returns false when
   * the run would not take it, so the caller can fall back.
   */
  const steerRun = useCallback(
    (text: string): boolean => {
      const queued = steerCurrentRun(text);
      if (!queued) return false;
      chat.setMessages((prev) => {
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i]?.role !== "user") continue;
          const target = prev[i]!;
          const next = [...prev];
          next[i] = {
            ...target,
            parts: [...target.parts, { type: "text", text: queued }],
          } as typeof target;
          return next;
        }
        return prev;
      });
      return true;
    },
    [chat.setMessages],
  );

  const runAgentSend = useCallback(
    async (
      opts: SendDocumentMessageOptions,
      text: string,
      messageId: string | undefined,
      sendGen: number,
    ): Promise<boolean> => {
      const ctx: AgentMessageContext = {
        path: opts.path,
        docName: opts.docName,
        viewingPage: opts.viewingPage,
        totalPages: opts.totalPages,
        userText: text,
        includeViewingPage: opts.includeViewingPage,
        webSearch: opts.webSearch === true,
      };
      pendingSendContextRef.current = ctx;
      beginAgentMessage(ctx);
      lastSendOptionsRef.current = {
        includeViewingPage: opts.includeViewingPage,
        webSearch: opts.webSearch === true,
      };
      streamAgentGenRef.current = agentGenRef.current;

      try {
        if (sendGen !== sendGenRef.current || streamAgentGenRef.current !== agentGenRef.current) {
          rollbackAgentMessage(ctx);
          return false;
        }
        const payload = await buildSendPayload({ ...opts, text }, text);
        if (
          sendGen !== sendGenRef.current ||
          streamAgentGenRef.current !== agentGenRef.current
        ) {
          // Identity-based: this stale continuation must only remove ITS ctx —
          // a newer send may have queued its own by now.
          rollbackAgentMessage(ctx);
          return false;
        }
        // Once the question is handed to the chat it is sent, even if a reload then tears the run down.
        let delivered = false;
        await sendWithImageFallback(
          { ...payload, messageId },
          (p) => ((delivered = true), (handedToChatRef.current = true), chat.sendMessage(p)),
          readSendError,
          clearSendError,
          () => rollbackOptimisticUser(messageId, text),
          () => {
            rollbackAgentMessage(ctx);
            if (pendingSendContextRef.current) {
              beginAgentMessage(pendingSendContextRef.current);
            }
          },
        );
        return delivered || sendGen === sendGenRef.current;
      } catch (e) {
        rollbackAgentMessage(ctx);
        const err = e instanceof Error ? e : new Error(String(e));
        setSendError(err);
        return false;
      } finally {
        handedToChatRef.current = false;
      }
    },
    [
      buildSendPayload,
      chat.sendMessage,
      readSendError,
      clearSendError,
      rollbackOptimisticUser,
    ],
  );

  const sendDocumentMessage = useCallback(
    async (opts: SendDocumentMessageOptions): Promise<boolean> => {
      if (isAgentBusyRef.current()) return false;

      const sendGen = sendGenRef.current;
      sendingRef.current = true;
      setSendPhase(true);
      try {
        if (!(await prepareForAgentSend())) return false;
        if (sendGen !== sendGenRef.current) return false;
        return await runAgentSend(opts, opts.text, undefined, sendGen);
      } finally {
        if (sendGen === sendGenRef.current) {
          sendingRef.current = false;
          setSendPhase(false);
          pendingSendContextRef.current = null;
        }
      }
    },
    [chat.status, prepareForAgentSend, runAgentSend],
  );

  const editUserMessage = useCallback(
    async (messageId: string, opts: SendDocumentMessageOptions): Promise<boolean> => {
      if (isAgentBusyRef.current()) return false;

      const sendGen = sendGenRef.current;
      sendingRef.current = true;
      setSendPhase(true);
      try {
        if (!(await prepareForAgentSend())) return false;
        if (sendGen !== sendGenRef.current) return false;
        return await runAgentSend(opts, opts.text, messageId, sendGen);
      } finally {
        if (sendGen === sendGenRef.current) {
          sendingRef.current = false;
          setSendPhase(false);
          pendingSendContextRef.current = null;
        }
      }
    },
    [chat.status, prepareForAgentSend, runAgentSend],
  );

  const regenerateDocumentMessage = useCallback(
    async (opts: RegenerateDocumentMessageOptions): Promise<boolean> => {
      if (isAgentBusyRef.current()) return false;

      const lastUser = findLastMessage(messagesRef.current, (m) => m.role === "user");
      if (!lastUser) return false;
      const text = extractUserText(lastUser);
      if (!text.trim()) return false;

      // Reuse the original send's options: a Retry/Regenerate of a web-enabled
      // message must run with web search again, or the answer silently changes.
      // The remembered send can only turn the page screenshot off: a reader told to switch it off
      // after the model rejected it must not have it attached again on Retry (v31.4).
      const includeViewingPage =
        opts.includeViewingPage === true && (lastSendOptionsRef.current?.includeViewingPage ?? true);
      const webSearch = lastSendOptionsRef.current?.webSearch ?? opts.webSearch === true;
      const sendOpts: SendDocumentMessageOptions = {
        ...opts,
        text,
        includeViewingPage,
        webSearch,
      };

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
        return await runAgentSend(sendOpts, text, lastUser.id, sendGen);
      } finally {
        if (sendGen === sendGenRef.current) {
          sendingRef.current = false;
          setSendPhase(false);
          pendingSendContextRef.current = null;
        }
      }
    },
    [chat.status, prepareForAgentSend, runAgentSend, clearSendError, chat.setMessages],
  );

  const clearChat = useCallback(() => {
    chat.stop();
    clearAgentRunAbortSignal();
    clearRunReaderSelection();
    chat.setMessages([]);
    chat.clearError();
    setSendError(undefined);
    setStreamProgress(null);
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
    return waitForStreamIdle({
      isBusy: () => isAgentBusyRef.current(),
      stop: () => chat.stop(),
      abortPendingSend,
      forceReset: () => {
        agentGenRef.current += 1;
        chat.stop();
        clearAgentRunAbortSignal();
        sendingRef.current = false;
        setSendPhase(false);
        setStreamProgress(null);
      },
    });
  }, [chat.stop, abortPendingSend]);

  return useMemo<DocAgent>(
    () => ({
      // The transcript, as the app writes and reads it.
      messages: {
        list: chat.messages,
        set: chat.setMessages,
        clear: clearChat,
      },
      // The run: sending, steering, stopping, and the state that describes it.
      run: {
        status: chat.status,
        error: activeError,
        errorMessage,
        progress: streamProgress,
        isBusy: () => isAgentBusyRef.current(),
        send: sendDocumentMessage,
        edit: editUserMessage,
        regenerate: regenerateDocumentMessage,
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
          // Per-message options must not leak into the next document's
          // Retry/Regenerate (e.g. doc A's include-page choice applied to doc B).
          lastSendOptionsRef.current = null;
          if (pruneTimeoutRef.current != null) {
            window.clearTimeout(pruneTimeoutRef.current);
            pruneTimeoutRef.current = null;
          }
          chat.stop();
          clearAgentRunAbortSignal();
          clearRunReaderSelection();
          chat.clearError();
          setSendError(undefined);
          setStreamProgress(null);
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
      chat.messages,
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
      streamProgress,
      historySettling,
      resolvedChatId,
      abortPendingSend,
      waitForStreamIdleFn,
      sendPhase,
    ],
  );
}
