import {
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { UIMessage } from "ai";
import { useI18n } from "../i18n";
import type { Workbench } from "../session/useWorkbench";
import type { useWorkbenchOverlays } from "../hooks/useWorkbenchOverlays";
import { focusReader } from "../lib/preview-actions";
import { useOverlaidPanel } from "../hooks/useOverlaidPanel";
import { ResizeHandle } from "./ResizeHandle";
import { pendingIndexPages } from "../document/index-queue";
import { activeFindings, subscribeFindings } from "../lib/finding-store";
import { getMarks, subscribeMarks } from "../lib/mark-store";
import { citationsByPage } from "../lib/page-citations";
import { lazyModule, useLazyModule } from "../hooks/useLazyModule";
import { ChatPanel, PreviewPane } from "../lazy-panels";
import { extractCitations, type Citation } from "../lib/citations";
import { visibleText } from "../lib/conversation-search";
import { usePageShown } from "../lib/first-view";
import { useCitationChecks } from "../hooks/useCitationChecks";
import { SearchScopeProvider } from "./SearchScope";
import { WorkspaceChromeProvider } from "./WorkspaceHeader";
import { readingSection, subscribeReadingSection } from "../lib/reading-section";
import { openableRecentFiles } from "../lib/recent-files";
import { buildSmartStarters } from "../lib/smart-starters";
import { failedQuestionIn, marginReplyFor } from "../features/preview/margin-reply";
import type { RevealedCitation } from "../features/preview/CitationHighlight";
import type { PdfRect } from "../lib/types";
import type { ChatPanelHandle } from "../pages/ChatPanel";
import { useDraftSeed } from "../hooks/useDraftSeed";
import { useChecklistRelay } from "../hooks/useChecklistRelay";
import type { SendOptions } from "../hooks/useChatSend";
import { splitQuote, withQuote } from "../lib/quoted-draft";
import type { LoadedDocument } from "../lib/types";

/**
 * The open document's two columns, and everything only they read (47.0): the
 * record's count, the margin column's notes and replies, the search scope and
 * the header's chrome. Split from `App` so the welcome screen's cold boot does
 * not carry the record, marks and index stores, the margin's citation logic
 * or the workspace header; `App` keeps what outlives a document (the composer
 * draft, the palette, the overlays) and what both columns share with it.
 */
export interface WorkspaceProps {
  s: Workbench;
  doc: LoadedDocument;
  prefsRevision: number;
  overlays: ReturnType<typeof useWorkbenchOverlays>;
  composerDraft: string;
  onComposerDraftChange: Dispatch<SetStateAction<string>>;
  panelTab: "chat" | "record";
  setPanelTab: (tab: "chat" | "record") => void;
  revealedFindingId: string | null;
  setRevealedFindingId: (id: string | null) => void;
  selectedMarkId: string | null;
  setSelectedMarkId: (id: string | null) => void;
  revealedCitation: RevealedCitation | null;
  /** The caret into the ask box on show. */
  focusAsk: () => void;
  jumpToDocumentPage: (page: number) => void;
  followCitation: (target: number, rects: PdfRect[] | null, notice?: string, secondPage?: RevealedCitation["secondPage"]) => void;
  bindChatRef: (handle: ChatPanelHandle | null) => void;
  /** Sends a margin question, or hands it to the panel when no provider is connected. */
  submitMargin: (text: string, opts?: SendOptions) => Promise<boolean>;
  retryMargin: () => Promise<void>;
  marginFocusNonce: number;
  requestScanAll: () => void;
  openExport: () => void;
  openPalette: () => void;
}

function PanelFallback() {
  const { t } = useI18n();
  return (
    <div className="panel-loading" aria-live="polite">
      <span className="preview-loading-spinner" aria-hidden />
      <span className="sr-only">{t("app.panelLoading")}</span>
    </div>
  );
}

/** Every citation in the settled answers — what the margin column's states are read from. */
function settledCitations(messages: readonly UIMessage[]): Citation[] {
  const out: Citation[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    out.push(...extractCitations(visibleText(message)));
  }
  return out;
}

/** Findings and marks on `path`, as of the record's `revision` (an argument for the compiler). */
function recordCountAsOf(path: string, revision: number): number {
  void revision;
  return activeFindings(path).length + getMarks(path).length;
}

/**
 * Pages still without usable text, as of the document's `pages` (which the
 * index replaces when it reads one). Read from the index queue's own record.
 */
function unscannedAsOf(path: string, pages: unknown): number {
  void pages;
  return pendingIndexPages(path).length;
}

/**
 * The margin column's sentences run the verification engine, which is not on
 * the cold-boot path (42.x): it loads once a document's answers cite something
 * — by then the chat has usually loaded it already.
 */
const answerNotes = lazyModule(() => import("../lib/answer-notes"));

type AnswerNotesModule = typeof import("../lib/answer-notes");

/**
 * `answerNotesByPage` as of `checks` — the checks of those answers'
 * citations, which it reads through the store. They are an argument so the
 * compiled component re-reads the notes exactly when one of them lands (42.x).
 */
function answerNotesAsOf(
  notes: AnswerNotesModule,
  path: string,
  messages: readonly UIMessage[],
  checks: readonly unknown[],
): ReturnType<AnswerNotesModule["answerNotesByPage"]> {
  void checks;
  return notes.answerNotesByPage(path, messages);
}

export function Workspace({
  s,
  doc,
  prefsRevision,
  overlays,
  composerDraft,
  onComposerDraftChange,
  panelTab,
  setPanelTab,
  revealedFindingId,
  setRevealedFindingId,
  selectedMarkId,
  setSelectedMarkId,
  revealedCitation,
  focusAsk,
  jumpToDocumentPage,
  followCitation,
  bindChatRef,
  submitMargin,
  retryMargin,
  marginFocusNonce,
  requestScanAll,
  openExport,
  openPalette,
}: WorkspaceProps) {
  const { t } = useI18n();
  const setAssistantOpen = s.assistant.setOpen;
  const agent = s.assistant.agent;
  const conn = s.assistant.connection;
  const agentBusy = agent.run.busy;
  const loading = s.document.phase === "switching";
  const assistantOpen = s.assistant.open;
  const pageShown = usePageShown();

  // A checklist's later parts (47.0). Here, not in ChatPanel: the panel is
  // unmounted while it is closed, and a part that ends then must still relay.
  useChecklistRelay({
    path: doc.path,
    stamp: doc.stamp ?? "",
    // The whole send, preparation included: a launch stopped or failed before the SDK
    // reaches "submitted" ends the part too, and must end the relay with it.
    busy: agentBusy,
    failed: agent.run.error !== undefined,
    messages: agent.messages.list,
    // Not from the composer (47.1.0): what the reader is typing meanwhile stays, and a
    // part that fails does not leave its long prompt there for them.
    send: (prompt, opts) => submitMargin(prompt, { ...opts, fromComposer: false }),
  });

  const [recordRevision, setRecordRevision] = useState(0);
  const [marginSessionActive, setMarginSessionActive] = useState(false);
  const [dismissedMarginReplyId, setDismissedMarginReplyId] = useState<string | null>(null);

  // The answer whose citation was followed from the panel over the page: its card takes the panel's place (55.0).
  const [followedAnswerId, setFollowedAnswerId] = useState<string | null>(null);
  const pressedAnswerRef = useRef<string | null>(null);
  const [handedFocus, setHandedFocus] = useState(0);
  const overlaid = useOverlaidPanel(doc.path, assistantOpen, () => setAssistantOpen(false, false));
  /** The panel gives way to what was picked in it, where it lies over the page. */
  const giveWay = () => {
    if (!overlaid || !assistantOpen) return;
    if (panelTab === "chat") {
      setFollowedAnswerId(pressedAnswerRef.current);
      setDismissedMarginReplyId(null);
      setMarginSessionActive(true);
    }
    setAssistantOpen(false, false);
    focusReader();
  };
  // The assistant's `show` turns the page under the panel: seen only if the panel goes. Not from under a question being
  // written; the keyboard goes on in the bar over the page, where the answer does.
  const onShown = useEffectEvent(() => {
    if (!revealedCitation || !overlaid || !assistantOpen || composerDraft.trim()) return;
    const typing = !!document.activeElement?.closest(".chat-column");
    pressedAnswerRef.current = null;
    giveWay();
    if (typing) setHandedFocus((n) => n + 1);
  });
  useEffect(() => onShown(), [revealedCitation?.nonce]);

  useEffect(() => {
    setMarginSessionActive(false);
    setFollowedAnswerId(null);
    setDismissedMarginReplyId(null);
  }, [doc.path]);

  useEffect(() => {
    setRecordRevision((n) => n + 1);
    // Both stores: the record shows the assistant's findings and the reader's
    // marks since 19.0, and a counter that only moved for half of it would
    // leave a deleted mark on screen.
    const bump = () => setRecordRevision((n) => n + 1);
    const unsubFindings = subscribeFindings(bump);
    const unsubMarks = subscribeMarks(bump);
    return () => {
      unsubFindings();
      unsubMarks();
    };
  }, [doc.path]);

  const recordCount = recordCountAsOf(doc.path, recordRevision);
  // Pages with no usable text yet — i.e. what a whole-document scan would send
  // to the vision model, and therefore bill for.
  const unscannedPages = unscannedAsOf(doc.path, doc.pages);

  // True while the reader is dragging the divider: the width transition is
  // for opening and closing, and interpolating every pointer move would make
  // the divider trail the pointer.
  const [panelDragging, setPanelDragging] = useState(false);
  useEffect(() => {
    if (!panelDragging) return;
    const end = () => setPanelDragging(false);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [panelDragging]);

  // The one search's conversation half (⌘F): what to search, and how to bring
  // a hit in front of the reader.
  const [revealedTurn, setRevealedTurn] = useState<{ id: string; nonce: number } | null>(null);
  const gotoMessage = useCallback(
    (id: string) => {
      setPanelTab("chat");
      setAssistantOpen(true, false);
      // Handed to the transcript (48.0), which draws the turn if it has not yet: looking for
      // its row from here gave up on an older answer after thirty frames.
      setRevealedTurn((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
    },
    [setAssistantOpen, setPanelTab],
  );
  const turnRevealed = useCallback(() => setRevealedTurn(null), []);
  // Stabilize messages fed to the PDF column (`SearchScope` and `citationsByPage`)
  // while a stream is actively emitting tokens every few milliseconds, so
  // `PreviewPane`, `PageGutter`, and `DocumentSearch` never re-render per token.
  // Held as state and adjusted while rendering (React's "storing information
  // from previous renders"), not written into a ref during render (42.x).
  const [settledMessages, setSettledMessages] = useState(agent.messages.list);
  if (!agentBusy && settledMessages !== agent.messages.list) {
    setSettledMessages(agent.messages.list);
  }

  const searchScope = useMemo(
    () => ({ messages: settledMessages, gotoMessage }),
    [settledMessages, gotoMessage],
  );

  // Which answers cite which page, for the page margin's indigo dots (19.0).
  const citedPages = useMemo(() => citationsByPage(settledMessages), [settledMessages]);

  // The margin column's entries (20.0): every sentence of every answer that
  // cites a page, with the state its evidence put it in. Recomputed when one
  // of *those* citations' checks lands (42.x) — the column has no chip of its
  // own to re-render it. It used to subscribe to every check in the app, so
  // the whole of `App` re-rendered for each chip of a streaming answer.
  const marginColumnActive = !assistantOpen;
  const marginPath = marginColumnActive ? doc.path : null;
  const marginCitations = useMemo(
    () => (marginPath ? settledCitations(settledMessages) : []),
    [marginPath, settledMessages],
  );
  const marginChecks = useCitationChecks(marginPath, marginCitations);
  const notesModule = useLazyModule(answerNotes, marginCitations.length > 0);
  const marginNotes = useMemo(
    () => (marginPath && notesModule ? answerNotesAsOf(notesModule, marginPath, settledMessages, marginChecks) : null),
    [notesModule, marginPath, settledMessages, marginChecks],
  );

  const askedQuote = useMemo(() => splitQuote(composerDraft).quote, [composerDraft]);
  const seedComposer = useDraftSeed(composerDraft, onComposerDraftChange);
  const askAboutSelection = useCallback(
    (text: string) => {
      const insert = text.trim();
      if (!insert) return;
      // A passage goes over the question, in place of the one before it (52.0); any other seed, into it.
      const { quote } = splitQuote(insert);
      if (quote) onComposerDraftChange((prev) => withQuote(quote, splitQuote(prev).rest));
      else seedComposer(insert);
      focusAsk();
    },
    [focusAsk, onComposerDraftChange, seedComposer],
  );
  // Words selected on the page, taken by the ask box itself (55.0): over the question in place of `inPlaceOf`
  // only, and the caret stays where the reader put it.
  const takePassage = useCallback(
    (text: string, inPlaceOf: string | null) =>
      onComposerDraftChange((prev) => {
        const had = splitQuote(prev);
        return had.quote === inPlaceOf ? withQuote(splitQuote(text).quote, had.rest) : prev;
      }),
    [onComposerDraftChange],
  );
  const page = s.document.page;
  // Read only while the bar shows it: another section otherwise renders nothing here.
  const suggests = !assistantOpen && settledMessages.length === 0;
  const reading = useSyncExternalStore(subscribeReadingSection, () => (suggests ? readingSection(doc.path) : undefined));
  const marginStarter = useMemo(
    () => (suggests ? buildSmartStarters(doc, page, doc.totalPages, t, reading)[0] : undefined),
    [suggests, doc, page, t, reading],
  );
  const marginReply = useMemo(() => {
    if (assistantOpen || !marginSessionActive) return null;
    const reply = marginReplyFor(agent.messages.list, { dismissedId: dismissedMarginReplyId, followedId: followedAnswerId });
    return reply && { ...reply, live: agent.run.status === "streaming" && reply.messageId === agent.messages.list.at(-1)?.id };
  }, [assistantOpen, marginSessionActive, agent.messages.list, agent.run.status, dismissedMarginReplyId, followedAnswerId]);
  const onSubmitMargin = useCallback(
    (text: string) => {
      setMarginSessionActive(true);
      setFollowedAnswerId(null);
      setDismissedMarginReplyId(null);
      void submitMargin(text);
    },
    [submitMargin],
  );
  const hasMessages = settledMessages.length > 0;
  const failedQuestion = useMemo(
    () => (agent.run.errorMessage ? failedQuestionIn(agent.messages.list) : null),
    [agent.run.errorMessage, agent.messages.list],
  );
  const marginAsk = useMemo(
    () =>
      assistantOpen
        ? undefined
        : {
            draft: composerDraft,
            busy: agentBusy,
            progress: agent.run.progress,
            errorMessage: agent.run.errorMessage,
            onDismissError: agent.run.clearError,
            failedQuestion,
            onRetry: () => {
              setMarginSessionActive(true);
              setFollowedAnswerId(null);
              void retryMargin();
            },
            reply: marginReply,
            onDismissReply: marginReply
              ? () => {
                  setDismissedMarginReplyId(marginReply.messageId);
                  // The latest answer does not step in for an earlier one put away.
                  if (followedAnswerId) setMarginSessionActive(false);
                  setFollowedAnswerId(null);
                }
              : undefined,
            onRevealCitation: followCitation,
            placeholder: hasMessages ? undefined : marginStarter,
            focusNonce: marginFocusNonce + handedFocus,
            onDraftChange: onComposerDraftChange,
            onSubmit: onSubmitMargin,
            onStop: agent.run.stop,
          },
    [
      assistantOpen,
      composerDraft,
      agentBusy,
      agent.run.progress,
      agent.run.errorMessage,
      agent.run.clearError,
      agent.run.stop,
      failedQuestion,
      retryMargin,
      marginReply,
      followedAnswerId,
      followCitation,
      hasMessages,
      marginStarter,
      marginFocusNonce,
      handedFocus,
      onComposerDraftChange,
      onSubmitMargin,
    ],
  );
  // The header's slot, and the chrome it draws (tabs + overflow actions).
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const workspaceChrome = useMemo(
    () => ({
      slot: headerSlot,
      panelTab,
      setPanelTab,
      recordCount,
      agentOpen: assistantOpen,
      hasMessages: agent.messages.list.length > 0,
      busy: agentBusy || loading || s.document.chatLoading,
      onOpenExport: openExport,
      onClearChat: overlays.openClearConfirm,
      onToggleAgent: () => setAssistantOpen(!assistantOpen),
      // The rail's two jobs, in the header since v34: the file name has the other documents, ⋯ has Settings.
      recents: openableRecentFiles(s.library.recentFiles),
      onOpenRecent: s.library.openPath,
      onOpenFile: s.library.openFileDialog,
      onOpenLibrary: overlays.toggleLibrary,
      onOpenSettings: overlays.openSettings,
      onOpenPalette: openPalette,
    }),
    [
      headerSlot,
      s.library.recentFiles,
      s.library.openPath,
      s.library.openFileDialog,
      overlays.toggleLibrary,
      overlays.openSettings,
      overlays.openClearConfirm,
      panelTab,
      setPanelTab,
      recordCount,
      assistantOpen,
      setAssistantOpen,
      agent.messages.list.length,
      agentBusy,
      loading,
      s.document.chatLoading,
      openExport,
      openPalette,
    ],
  );

  // Apart from the panel's other props: among them it was made anew with every letter of the draft, and every
  // citation of the conversation drawn again with it.
  const reveal: ComponentProps<typeof ChatPanel>["reveal"] = {
    onJumpToPage: (target) => {
      giveWay();
      jumpToDocumentPage(target);
    },
    onRevealFinding: (id, target) => {
      giveWay();
      jumpToDocumentPage(target);
      setRevealedFindingId(id);
    },
    onRevealCitation: (...citation) => {
      giveWay();
      followCitation(...citation);
    },
    onSelectMark: (target, id) => {
      giveWay();
      jumpToDocumentPage(target);
      setSelectedMarkId(id);
    },
  };

  return (
    <WorkspaceChromeProvider value={workspaceChrome}>
      <SearchScopeProvider value={searchScope}>
        <div className={`v3-workspace ${assistantOpen ? "" : "agent-hidden"}`}>
          {/* The one header draws here (PreviewToolbar portals into it):
              it spans both columns, which is what makes it one strip. */}
          <div className="workspace-header-slot" ref={setHeaderSlot} />
          <div className="v3-columns">
            <Suspense fallback={<PanelFallback />}>
              <PreviewPane
                doc={doc}
                page={page}
                onPageChange={s.document.setPage}
                resume={s.document.resume}
                onReadTo={s.document.readTo}
                prefsRevision={prefsRevision}
                onOpenAiSettings={overlays.openSettings}
                onAskAboutSelection={askAboutSelection}
                onTakePassage={takePassage}
                askedQuote={askedQuote}
                selectedFindingId={revealedFindingId}
                onSelectFinding={setRevealedFindingId}
                selectedMarkId={selectedMarkId}
                onSelectMark={setSelectedMarkId}
                revealedCitation={revealedCitation}
                citations={citedPages}
                notes={marginNotes}
                marginColumn={!assistantOpen || overlaid}
                marginAsk={marginAsk}
                onRevealMessage={gotoMessage}
                onReadRest={requestScanAll}
              />
            </Suspense>

            {assistantOpen && !overlaid && (
              <ResizeHandle
                onPointerDown={(e) => {
                  setPanelDragging(true);
                  s.assistant.shell.resize.onPointerDown(e);
                }}
                onNudge={s.assistant.shell.resize.nudgeWidth}
                onReset={s.assistant.shell.resize.resetWidth}
                value={s.assistant.shell.resize.width}
                min={s.assistant.shell.resize.min}
                max={s.assistant.shell.resize.max}
              />
            )}
            <div
              className={`chat-column ${assistantOpen ? "" : "chat-column-hidden"}${
                panelDragging ? " chat-column-dragging" : ""
              }${overlaid ? " chat-column-over" : ""}`}
              style={assistantOpen ? { width: s.assistant.shell.resize.width } : undefined}
              aria-hidden={!assistantOpen}
              onClickCapture={(e) => {
                const row = (e.target as Element).closest<HTMLElement>("[data-message-id]");
                if (row) pressedAnswerRef.current = row.dataset.messageId ?? null;
              }}
            >
              <Suspense fallback={<PanelFallback />}>
                {/* Mounted only while the column shows (v34): closed, the margin asks through
                    the session's own send, and a hidden panel no longer re-renders per token. */}
                {assistantOpen && !pageShown && <PanelFallback />}
                {assistantOpen && pageShown && (
                  <ChatPanel
                    ref={bindChatRef}
                    doc={doc}
                    page={page}
                    agent={agent}
                    connection={conn}
                    session={{ loading, chatLoading: s.document.chatLoading }}
                    composerDraft={composerDraft}
                    onComposerDraftChange={onComposerDraftChange}
                    panel={{
                      tab: panelTab,
                      setTab: setPanelTab,
                      revision: recordRevision,
                      revealedTurn,
                      revealTurn: gotoMessage,
                      onTurnRevealed: turnRevealed,
                    }}
                    reveal={reveal}
                    scan={{ count: unscannedPages, onScanAllPages: requestScanAll }}
                    onConfigureApi={overlays.openSettings}
                    settingsOpen={s.assistant.shell.settingsOpen}
                  />
                )}
              </Suspense>
            </div>
          </div>
        </div>
      </SearchScopeProvider>
    </WorkspaceChromeProvider>
  );
}
