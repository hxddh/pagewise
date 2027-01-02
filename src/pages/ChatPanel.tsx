import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../i18n";
import { useConversationKeys } from "../hooks/useConversationKeys";
import { PageRefContext } from "../components/Markdown";
import { CitationContext, type CitationEnv } from "../components/CitationChip";
import type { PdfRect } from "../lib/types";
import { requestOpenDocSearch } from "../lib/events";
import { findingsAreStale } from "../lib/finding-store";
import { answerReadPages } from "../components/MessageContent";
import { checklistAnswerIds, checklistTask, claimChecklistRun, setChecklistRelay, type ChecklistTask } from "../lib/checklist-task";
import { checklistMessage, startChecklistRelay } from "../hooks/useChecklistRelay";

const RecordPanel = lazy(() =>
  import("../components/RecordPanel").then((m) => ({ default: m.RecordPanel })),
);
import { ChatEmptyState } from "../components/ChatEmptyState";
import type { LoadedDocument } from "../lib/types";
import type { DocAgent } from "../hooks/useDocAgent";
import { MessageList } from "./chat/MessageList";
import { Composer, focusComposerInput } from "./chat/Composer";
import { ChatNotices } from "./chat/ChatNotices";
import type { AskedTask } from "../lib/asked-task";
import { useChatSend, type SendOptions } from "../hooks/useChatSend";
import { useRecordBridge } from "./chat/useRecordBridge";
import { ASSISTANT_PANEL_ID } from "../lib/panel-ids";

export interface ChatPanelHandle {
  focusComposer: () => void;
  submitQuestion: (text: string) => void;
}

/**
 * The assistant column: which half is showing, how the transcript and the
 * record talk to each other, and the section the composer sits in. The
 * transcript, the input, the notices, the send state machine and the record
 * bridge are their own files since 19.0; the header that used to live here is
 * the workspace's one strip, which is why the tabs arrive as a prop.
 */
export interface ChatPanelProps {
  doc: LoadedDocument | null;
  /** The page the reader is on. */
  page: number;
  /** The run, the transcript and the history, grouped (see useDocAgent). */
  agent: DocAgent;
  /** What the provider and settings allow. */
  connection: {
    hasApiKey: boolean;
    agentToolsSupported: boolean;
    settingsReady: boolean;
  };
  session: { loading: boolean; chatLoading: boolean };
  composerDraft: string;
  onComposerDraftChange: (value: string) => void;
  /** Which half of the column is showing, owned by the workspace header. */
  panel: {
    tab: "chat" | "record";
    setTab: (tab: "chat" | "record") => void;
    /** Findings-store revision, so the record redraws when it changes. */
    revision: number;
    /** A turn to show, from the record, the margin or search: held until the transcript has shown it. */
    revealedTurn: { id: string; nonce: number } | null;
    /** Switch to the transcript and point at one turn. */
    revealTurn: (id: string) => void;
    onTurnRevealed: () => void;
  };
  /** Turning to pages, from answers, from the record, and from the margin. */
  reveal: {
    onJumpToPage?: (page: number) => void;
    onRevealFinding?: (id: string, page: number) => void;
    onRevealCitation?: (
      page: number,
      rects: PdfRect[] | null,
      notice?: string,
      secondPage?: { page: number; rects: PdfRect[] },
    ) => void;
    /** Turn to a mark and open its note. */
    onSelectMark?: (page: number, id: string) => void;
  };
  /** Pages with no text yet, and the way to read them. */
  scan: { count: number; onScanAllPages?: () => void };
  onConfigureApi: () => void;
  /**
   * Settings is on screen. A question queued before any provider was connected
   * waits for it to close, so a key half-typed into an autosaving field is not
   * the one it goes out with (24.0).
   */
  settingsOpen?: boolean;
}

/** A question asked before a provider was connected, waiting to go (24.0). */
interface QueuedQuestion {
  /** The document it was asked of: another may hold the same words unsent (57.0). */
  path: string;
  text: string;
  /** A checklist's claim and relay start (v47): they run when it is sent, not when it was queued. */
  opts?: SendOptions;
}

// `ref` is a prop (React 19): `memo(forwardRef(…))` is the shape it replaces.
export const ChatPanel = memo(function ChatPanel(
  {
    doc,
    page,
    agent,
    connection,
    session,
    composerDraft,
    onComposerDraftChange,
    panel,
    reveal,
    scan,
    onConfigureApi,
    settingsOpen = false,
    ref,
  }: ChatPanelProps & { ref?: React.Ref<ChatPanelHandle> },
) {
  const { t } = useI18n();
  // Citations lead back to the open document; with none open they are text.
  // Keyed on the document's path and length, not the `doc` object: every chip
  // reads this context, and a new `doc` with the same file must not re-render
  // them all.
  const docPath = doc ? doc.path : null;
  const docTotalPages = doc ? (doc.totalPages ?? 0) : 0;
  const { onRevealCitation, onJumpToPage } = reveal;
  const citationEnv = useMemo<CitationEnv | null>(
    () =>
      docPath !== null
        ? {
            path: docPath,
            totalPages: docTotalPages,
            onReveal: (target, rects, notice, secondPage) => {
              if (onRevealCitation) {
                onRevealCitation(target, rects, notice, secondPage);
              } else {
                onJumpToPage?.(target);
              }
            },
            // A red chip's next steps (24.0): look for the words elsewhere in
            // the document, or put a request to cite again in the composer.
            // The request is not sent — it costs a call, and the reader may
            // want to word it differently — so it waits for Enter.
            onSearch: (text) => requestOpenDocSearch(text),
            onAsk: (text) => {
              onComposerDraftChange(text);
              requestAnimationFrame(() => focusComposerInput(composerRef.current));
            },
          }
        : null,
    [docPath, docTotalPages, onRevealCitation, onJumpToPage, onComposerDraftChange],
  );
  // Keyed by path: dismissing the scan offer must not hide it for the next doc.
  const [scanHintDismissed, setScanHintDismissed] = useState<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const composerDraftRef = useRef(composerDraft);
  // Read through a ref: the error prop settles a render after a reject.
  const errorMessageRef = useRef(agent.run.errorMessage);
  // Copied after each commit, not while rendering (42.x: a render-time ref
  // write kept the compiler off the panel).
  useLayoutEffect(() => {
    composerDraftRef.current = composerDraft;
    errorMessageRef.current = agent.run.errorMessage;
  });

  const busy = agent.run.status === "streaming" || agent.run.status === "submitted";
  const agentBusy = agent.run.busy;
  const interactionBusy = busy || session.chatLoading || agentBusy;

  useEffect(() => {
    setScanHintDismissed(null);
  }, [doc?.path]);

  const readDraft = useCallback(() => composerDraftRef.current, []);
  const { send, regenerate, retry } = useChatSend({
    doc,
    page,
    agent,
    busy,
    chatLoading: session.chatLoading,
    interactionBusy,
    hasApiKey: connection.hasApiKey,
    onConfigureApi,
    onComposerDraftChange,
    readDraft,
    stickToBottomRef,
  });

  // The question a reader typed before connecting AI (24.0). Enter used to
  // open Settings and leave it at that: the reader had to come back, find the
  // box, and send again. Now it is kept — in the composer, where they can see
  // it — and goes out by itself once a provider is connected and Settings has
  // closed. The ref is the source of truth so a re-render cannot send it
  // twice; the state is only what the empty state shows.
  const queuedRef = useRef<QueuedQuestion | null>(null);
  const [questionQueued, setQuestionQueued] = useState(false);
  const setQueued = useCallback((next: QueuedQuestion | null) => {
    queuedRef.current = next;
    setQuestionQueued(next !== null);
  }, []);

  const sendOrQueue = useCallback(
    (text: string, opts?: SendOptions) => {
      if (panel.tab === "record") {
        panel.setTab("chat");
      }
      // Only a plain ask waits: a correction belongs to a run, and without a
      // document there is nothing to ask about.
      if (doc && connection.settingsReady && !connection.hasApiKey && !interactionBusy) {
        const trimmed = text.trim();
        if (trimmed) {
          if (composerDraftRef.current.trim() !== trimmed) onComposerDraftChange(trimmed);
          setQueued({ path: doc.path, text: trimmed, ...(opts ? { opts } : {}) });
        }
      }
      return send(text, opts);
    },
    [doc, connection.settingsReady, connection.hasApiKey, interactionBusy, panel, onComposerDraftChange, send, setQueued],
  );

  const handleConfigureApi = useCallback(() => {
    const trimmed = composerDraftRef.current.trim();
    if (doc && connection.settingsReady && !connection.hasApiKey && trimmed && !interactionBusy) {
      // Keep a queued checklist's options when the same question is queued again.
      const kept = queuedRef.current?.text === trimmed ? queuedRef.current.opts : undefined;
      setQueued({ path: doc.path, text: trimmed, ...(kept ? { opts: kept } : {}) });
    }
    onConfigureApi();
  }, [doc, connection.settingsReady, connection.hasApiKey, interactionBusy, onConfigureApi, setQueued]);

  useImperativeHandle(
    ref,
    () => ({
      focusComposer: () => focusComposerInput(composerRef.current),
      submitQuestion: (text: string) => {
        void sendOrQueue(text);
      },
    }),
    [sendOrQueue],
  );

  useEffect(() => {
    const queued = queuedRef.current;
    if (!queued) return;
    if (composerDraft.trim() !== queued.text || doc?.path !== queued.path) {
      setQueued(null);
      return;
    }
    if (settingsOpen || !connection.hasApiKey || !doc) return;
    setQueued(null);
    void send(queued.text, queued.opts);
  }, [composerDraft, settingsOpen, connection.hasApiKey, doc, send, setQueued]);

  const record = useRecordBridge({ doc, messages: agent.messages.list });

  const handleRegenerate = useCallback((readAll?: boolean) => {
    void regenerate(readAll);
  }, [regenerate]);

  const handleEdit = useCallback(
    (messageId: string, text: string) =>
      agent.run.edit(messageId, {
        text,
        path: doc?.path ?? "",
        docName: doc?.name ?? "",
        docKind: doc?.kind ?? "pdf",
        viewingPage: page,
        totalPages: doc?.totalPages ?? 0,
      }),
    [agent.run, doc?.path, doc?.name, doc?.kind, doc?.totalPages, page],
  );

  // Alt+Up / Alt+Down walk the conversation, on the panel root so it works
  // while the composer has focus; the find chord is the workspace's search.
  const convKeys = useConversationKeys(messagesRef, stickToBottomRef);
  // What a checklist task's runs read (46.0): its own answers, including one
  // a launch was steered into, and not the questions asked in between.
  const messageList = agent.messages.list;
  const pagesRead = useCallback(
    (task: ChecklistTask) => {
      const ids = checklistAnswerIds(
        task,
        messageList.map((m) => checklistMessage(m)),
      );
      return messageList.flatMap((m) => (ids.has(m.id) ? answerReadPages(m) : []));
    },
    [messageList],
  );
  // A checklist prompt sent while a run streams is steered into it (useChatSend):
  // that answer is the run's. Otherwise the next answer to start is. Claimed
  // inside the send (47.1.0), once it is known which it was, and only if it goes:
  // a steer that found no run open yet becomes a new question, and a click while
  // a send is being prepared is refused and must not restart the relay.
  const runRecordPrompt = useCallback(
    (text: string, opts?: { checklist?: boolean; task?: AskedTask }) => {
      if (!opts?.checklist || !doc) {
        void sendOrQueue(text, { task: opts?.task });
        return;
      }
      const path = doc.path;
      const stamp = doc.stamp ?? "";
      const last = messageList.at(-1);
      void sendOrQueue(text, {
        task: opts.task,
        onDispatch: ({ steered }) => {
          const into = steered && last?.role === "assistant" ? last.id : undefined;
          claimChecklistRun(path, { at: Date.now(), into, prompt: text, after: last?.id });
          // The reader's own launch or Continue starts a relay; the Workspace's
          // `useChecklistRelay` sends the parts after it, panel open or closed.
          const before = checklistTask(path)?.relay;
          startChecklistRelay(path, stamp);
          const started = checklistTask(path)?.relay;
          return () => {
            if (started && checklistTask(path)?.relay === started) setChecklistRelay(path, before);
          };
        },
      });
    },
    [doc, messageList, sendOrQueue],
  );

  return (
    <PageRefContext.Provider value={reveal.onJumpToPage ?? null}>
      <CitationContext.Provider value={citationEnv}>
        <section
          className="chat-panel"
          id={ASSISTANT_PANEL_ID}
          role="tabpanel"
          aria-label={t("agent.title")}
          onKeyDown={convKeys.onKeyDown}
        >
          {panel.tab === "record" ? (
            <Suspense fallback={null}>
              <RecordPanel
                path={doc?.path ?? ""}
                revision={panel.revision}
                currentPage={page}
                stale={doc ? findingsAreStale(doc.path, doc.stamp ?? "") : false}
                stamp={doc?.stamp ?? ""}
                totalPages={doc?.totalPages ?? 0}
                onJumpToPage={(target) => reveal.onJumpToPage?.(target)}
                onRevealFinding={reveal.onRevealFinding}
                onSelectMark={reveal.onSelectMark}
                onRevealMessage={panel.revealTurn}
                hasMessage={record.hasMessage}
                onRunPrompt={doc ? runRecordPrompt : undefined}
                // The whole send, its preparation included (47.1.0): Continue waits for it,
                // and a playbook waits where the send would be refused rather than steered.
                busy={interactionBusy}
                sendBlocked={interactionBusy && !(busy && !session.chatLoading)}
                pagesRead={pagesRead}
              />
            </Suspense>
          ) : (
            <MessageList
              path={doc?.path}
              messages={agent.messages.list}
              chatLoading={session.chatLoading}
              busy={busy}
              agentBusy={agentBusy}
              settling={agent.history.settling}
              activity={agent.run.progress}
              interactionBusy={interactionBusy}
              listRef={messagesRef}
              stickToBottomRef={stickToBottomRef}
              reveal={panel.revealedTurn}
              onRevealed={panel.onTurnRevealed}
              canRegenerate={!!doc}
              onRegenerate={handleRegenerate}
              onKeep={doc ? record.keepClaim : undefined}
              onKeepVerified={doc ? record.keepVerified : undefined}
              onEdit={handleEdit}
              // The form says it, so the notice under the transcript goes: its Retry would ask
              // the question as it was before the edit.
              readEditError={() => {
                const said = errorMessageRef.current;
                agent.run.clearError();
                return said;
              }}
              empty={
                <ChatEmptyState
                  hasApiKey={connection.hasApiKey}
                  agentToolsSupported={connection.agentToolsSupported}
                  settingsReady={connection.settingsReady}
                  hasDocument={!!doc}
                  doc={doc}
                  totalPages={doc?.totalPages}
                  previewPage={page}
                  onConfigureApi={handleConfigureApi}
                  questionQueued={questionQueued}
                  onExamplePrompt={(text, opts) => {
                    if (opts?.editOnly) {
                      onComposerDraftChange(text);
                      composerRef.current?.focus();
                      return;
                    }
                    void sendOrQueue(text);
                  }}
                />
              }
            />
          )}

          {/* The scan offer shows where the symptom does, after at least one
              turn — a remedy, not a welcome. */}
          <ChatNotices
            unscanned={scan.count}
            onScanAll={agent.messages.list.length > 0 ? scan.onScanAllPages : undefined}
            scanDismissed={!!doc && scanHintDismissed === doc.path}
            onDismissScan={() => setScanHintDismissed(doc?.path ?? null)}
            error={agent.run.error}
            errorMessage={agent.run.errorMessage}
            onRetry={() => void retry()}
            onOpenSettings={onConfigureApi}
            onDismissError={agent.run.clearError}
            interactionBusy={interactionBusy}
            canRetry={!!doc}
          />

          <Composer
            draft={composerDraft}
            onDraftChange={onComposerDraftChange}
            onSend={sendOrQueue}
            busy={busy}
            agentBusy={agentBusy}
            loading={session.loading}
            hasApiKey={connection.hasApiKey}
            hasDocument={!!doc}
            onStop={agent.run.stop}
            textareaRef={composerRef}
          />
        </section>
      </CitationContext.Provider>
    </PageRefContext.Provider>
  );
});
