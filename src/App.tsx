import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { UIMessage } from "ai";
import { ToastProvider, useToast } from "./hooks/useToast";
import { subscribeStoreProblem, subscribeStoreUnreadable, subscribeWriteHealth } from "./lib/store-health";
import { BACKED_UP_STORES, restoreStoreFile } from "./lib/atomic-store";
import { useWorkbench } from "./session/useWorkbench";
import { useI18n } from "./i18n";
import { canInstallInPlace, getRelease, markReleaseOffered, releaseToOffer } from "./lib/update-check";
import { resolveAppVersion } from "./lib/app-version";
import { isTauriRuntime } from "./lib/runtime";
import { DropOverlay } from "./components/DropOverlay";
import { ResizeHandle } from "./components/ResizeHandle";
import { LoadingOverlay } from "./components/LoadingOverlay";
import { ToastViewport } from "./components/ToastViewport";
import { Button } from "./components/ui/Button";
import { Input } from "./components/ui/Field";
import { Modal } from "./components/ui/Modal";
import { WelcomeView } from "./components/WelcomeView";
import { FileErrorBanner } from "./components/FileErrorBanner";
import { ConfirmDialog } from "./components/overlays/ConfirmDialog";
import { indexWholeDocument, pendingIndexPages } from "./document/index-queue";
import { ocrEnabled } from "./lib/ocr/ocr-service";
import { getVisionCallCount } from "./lib/usage-tracker";
import type { ExportAvailability, ExportChoice } from "./components/ExportDialog";
import { activeFindings, subscribeFindings } from "./lib/finding-store";
import { useAppCommands } from "./hooks/useAppCommands";
import { printDocument } from "./lib/print-document";
import { useWorkbenchOverlays } from "./hooks/useWorkbenchOverlays";
import { useWorkbenchPrefs } from "./hooks/useWorkbenchPrefs";
import { openableRecentFiles } from "./lib/recent-files";
import { getMarks, subscribeMarks } from "./lib/mark-store";
import { citationsByPage } from "./lib/page-citations";
import { lazyModule, useLazyModule } from "./hooks/useLazyModule";
import { ChatPanel, PreviewPane } from "./lazy-panels";
import { extractCitations, type Citation } from "./lib/citations";
import { visibleText } from "./lib/conversation-search";
import { useCitationChecks } from "./hooks/useCitationChecks";
import { subscribeReclaimedSteer } from "./lib/agent-steering";
import { SearchScopeProvider, focusMessageRow } from "./components/SearchScope";
import { WorkspaceChromeProvider } from "./components/WorkspaceHeader";
import { focusReader, previewJumpToPage, registerRevealAction } from "./lib/preview-actions";
import { isOverlayOpen, isTypingTarget } from "./lib/shortcut-guards";
import { useDraftSeed } from "./hooks/useDraftSeed";
import { useChatSend } from "./hooks/useChatSend";
import { useNativeMenu } from "./hooks/useNativeMenu";
import { useRecentMenu } from "./hooks/useRecentMenu";
import { useRunAttention } from "./hooks/useRunAttention";
import { buildSmartStarters } from "./lib/smart-starters";
import { marginReplyFor } from "./features/preview/margin-reply";
import { useRevealSettledAnswer } from "./features/preview/reveal-settled-answer";
import { syncWindowTitle } from "./lib/titlebar";
import type { RevealedCitation } from "./features/preview/CitationHighlight";
import type { PdfRect } from "./lib/types";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/preview.css";
import "./styles/settings.css";
import "./styles/app/01-base.css";
import "./styles/app/02-shell-layout.css";
import "./styles/app/03-preview-pane.css";
import "./styles/app/04-chat.css";
import "./styles/app/05-chat-empty-composer.css";
import "./styles/app/06-drawer-overlay.css";
import "./styles/app/07-preview-chrome.css";
import "./styles/app/08-recents-toasts.css";
import "./styles/app/09-palette-status.css";
import "./styles/app/10-agent-activity.css";
import "./styles/app/11-pdf-layers.css";
import "./styles/app/12-shell-rail.css";
import "./styles/app/13-chat-late.css";
import "./styles/app/14-states.css";

const SettingsDrawer = lazy(() =>
  import("./components/SettingsDrawer").then((m) => ({ default: m.SettingsDrawer })),
);
const RecentFilesDrawer = lazy(() =>
  import("./components/RecentFilesDrawer").then((m) => ({ default: m.RecentFilesDrawer })),
);
const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);
const ExportDialog = lazy(() =>
  import("./components/ExportDialog").then((m) => ({ default: m.ExportDialog })),
);
// Type-only: the panel stays lazily loaded, but its imperative handle is what
// "Ask about this" uses to put the caret in the composer.
import type { ChatPanelHandle } from "./pages/ChatPanel";
import { isCommandKey } from "./lib/shortcut-display";

/** Start-up settles before the one request to GitHub (v31 E8). */
const UPDATE_CHECK_DELAY_MS = 15_000;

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
const answerNotes = lazyModule(() => import("./lib/answer-notes"));

type AnswerNotesModule = typeof import("./lib/answer-notes");

/**
 * `answerNotesByPage` as of `checks` — the checks of those answers'
 * citations, which it reads through the store. They are an argument so the
 * compiled `App` re-reads the notes exactly when one of them lands (42.x).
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

function AppContent() {
  const { t } = useI18n();
  const { showToast } = useToast();
  const s = useWorkbench();
  const prefs = useWorkbenchPrefs();
  const overlays = useWorkbenchOverlays(s.assistant.shell.setSettingsOpen);

  const [composerDraft, setComposerDraft] = useState("");
  /**
   * The recorded claim the reader asked to see: the one piece of state both
   * columns need — the record panel picks it, the page draws it. The page it
   * was found on comes with it (a claim can cite several).
   */
  const [revealedFindingId, setRevealedFindingId] = useState<string | null>(null);
  /**
   * The mark the reader picked — on the page, in the margin, or in the record.
   * It lives here since 19.0 because the record panel is in the other column:
   * a mark selected there has to reach the preview to open its note.
   */
  const [selectedMarkId, setSelectedMarkId] = useState<string | null>(null);
  // The citation the reader last followed from an answer. PreviewPane forgets
  // it once they leave its page; the nonce lets the same one be followed twice.
  const [revealedCitation, setRevealedCitation] = useState<RevealedCitation | null>(null);
  // Which half of the assistant column is showing, and how many entries the
  // record holds. Both live here since 19.0: the tabs are in the workspace
  // header, and the badge beside them is drawn from the same subscription.
  const [panelTab, setPanelTab] = useState<"chat" | "record">("chat");
  const [recordRevision, setRecordRevision] = useState(0);
  // Declared before the effect below that resets them on a document switch:
  // the compiler reads a setter used ahead of its `useState` as a use before
  // initialisation (42.x).
  const [marginSessionActive, setMarginSessionActive] = useState(false);
  const [dismissedMarginReplyId, setDismissedMarginReplyId] = useState<string | null>(null);
  const [passwordDraft, setPasswordDraft] = useState("");

  const doc = s.document.doc;
  // Taken off `s.assistant` once: a callback calling `s.assistant.setOpen(…)`
  // depends, to the compiler, on all of `s.assistant`.
  const setAssistantOpen = s.assistant.setOpen;
  const agent = s.assistant.agent;
  const conn = s.assistant.connection;
  const agentBusy = agent.run.isBusy();
  const loading = s.document.phase === "switching";

  useEffect(() => {
    setComposerDraft("");
    setRevealedFindingId(null);
    setSelectedMarkId(null);
    setRevealedCitation(null);
    setMarginSessionActive(false);
    setDismissedMarginReplyId(null);
  }, [doc?.path]);

  // The window's title names the document (v34): the Window menu, the Dock and Mission Control read it.
  useEffect(() => syncWindowTitle(doc?.name ?? null), [doc?.name]);

  useEffect(() => {
    setPasswordDraft("");
  }, [s.document.passwordPrompt.path]);

  useEffect(
    () =>
      subscribeReclaimedSteer((note) => {
        setComposerDraft((prev) => (prev.trim() ? `${prev}\n${note}` : note));
      }),
    [],
  );

  // A store file the app could not read is the one failure the stores cannot
  // report through their return values — they answer a failed read the only way
  // they can, as "no data". Say it out loud instead, and say the one thing that
  // matters to the reader: the file was left exactly as it was (20.0).
  useEffect(
    () =>
      subscribeStoreUnreadable((store) =>
        showToast(
          t("toast.storeUnreadable", { file: store.file }),
          "error",
          // The marks and the record keep a last good copy (38.0): one press puts it back and reloads.
          BACKED_UP_STORES.includes(store.file)
            ? {
                label: t("toast.storeRestore"),
                onClick: () => {
                  void restoreStoreFile(store.file).then(
                    (restored) => (restored ? window.location.reload() : showToast(t("toast.storeRestoreNone", { file: store.file }), "error")),
                    () => showToast(t("toast.storeRestoreNone", { file: store.file }), "error"),
                  );
                },
              }
            : undefined,
        ),
      ),
    [showToast, t],
  );

  // A write a store held back on purpose: the file is a later version's, or
  // the record is full. Nothing on disk is lost; what the reader just did is
  // not saved, and that is the sentence they need (21.0).
  useEffect(
    () =>
      subscribeStoreProblem(({ file, problem }) =>
        showToast(
          t(problem === "newer" ? "toast.storeNewer" : "toast.storeFull", { file }),
          "error",
        ),
      ),
    [showToast, t],
  );

  // A newer release, offered until answered, as a link to its page (v31 E8): checked at
  // most once a day, after start-up has settled, and silent when offline.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const release = await releaseToOffer(await resolveAppVersion());
        if (!release || cancelled) return;
        const inPlace = await canInstallInPlace();
        if (cancelled) return;
        showToast(t("toast.updateAvailable", { version: release.version }), "default", {
          label: t(inPlace ? "toast.updateInstall" : "toast.updateDownload"),
          onClick: () => {
            markReleaseOffered(release.version);
            void getRelease(release);
          },
          // Stays until answered; closed unanswered, it comes back with the next check (v31.1).
          onDismiss: () => markReleaseOffered(release.version),
        });
      })();
    }, UPDATE_CHECK_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showToast, t]);

  // A write that failed outright — the conversation, the marks, the record.
  // Said once when a kind starts failing (store health dedupes the retries);
  // the header's "Not saved" carries it after the toast is gone (24.0).
  useEffect(
    () =>
      subscribeWriteHealth(({ kind, failed }) => {
        if (failed) showToast(t(`toast.writeFailed.${kind}`), "error");
      }),
    [showToast, t],
  );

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
  }, [doc?.path]);

  const recordCount = doc ? recordCountAsOf(doc.path, recordRevision) : 0;

  const chatRef = useRef<ChatPanelHandle | null>(null);
  // A margin question asked before a provider is connected waits for the panel, which queues it
  // until Settings has one (24.0); every other margin question is sent from here.
  const pendingPanelQuestionRef = useRef<string | null>(null);
  const [paletteEverOpened, setPaletteEverOpened] = useState(false);
  const [libraryEverOpened, setLibraryEverOpened] = useState(false);
  const [settingsEverOpened, setSettingsEverOpened] = useState(false);
  const [focusComposerNonce, setFocusComposerNonce] = useState(0);
  const [marginFocusNonce, setMarginFocusNonce] = useState(0);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (overlays.libraryOpen) setLibraryEverOpened(true);
  }, [overlays.libraryOpen]);

  useEffect(() => {
    if (s.assistant.shell.settingsOpen) setSettingsEverOpened(true);
  }, [s.assistant.shell.settingsOpen]);

  const bindChatRef = useCallback((handle: ChatPanelHandle | null) => {
    chatRef.current = handle;
    const pending = pendingPanelQuestionRef.current;
    if (handle && pending !== null) {
      pendingPanelQuestionRef.current = null;
      handle.submitQuestion(pending);
    }
  }, []);
  // Asking from the margin goes through the same send the panel uses, held here in the
  // session layer (v34): the panel no longer has to be mounted, hidden, for the margin to ask.
  const composerDraftRef = useRef(composerDraft);
  useLayoutEffect(() => {
    composerDraftRef.current = composerDraft;
  });
  const marginStickRef = useRef(true);
  const readComposerDraft = useCallback(() => composerDraftRef.current, []);
  const { send: sendFromMargin } = useChatSend({
    doc,
    page: s.document.page,
    agent,
    busy: agent.run.status === "streaming" || agent.run.status === "submitted",
    chatLoading: s.document.chatLoading,
    interactionBusy:
      agent.run.status === "streaming" || agent.run.status === "submitted" || s.document.chatLoading || agentBusy,
    hasApiKey: conn.hasApiKey,
    onConfigureApi: overlays.openSettings,
    onComposerDraftChange: setComposerDraft,
    readDraft: readComposerDraft,
    stickToBottomRef: marginStickRef,
  });

  const jumpToDocumentPage = useCallback(
    (target: number) => {
      if (!previewJumpToPage(target)) s.document.setPage(target);
    },
    [s.document],
  );
  // A citation chip, in the panel or in the margin's answer: turn to its page
  // and light its words, or say why nothing lit, in the chip's words (21.0).
  const revealCitation = useCallback(
    (target: number, rects: PdfRect[] | null, notice?: string, secondPage?: RevealedCitation["secondPage"]) => {
      jumpToDocumentPage(target);
      setRevealedCitation(rects ? { page: target, rects, secondPage, nonce: Date.now() } : null);
      if (notice) showToast(notice);
    },
    [jumpToDocumentPage, showToast],
  );
  // A chip the reader pressed hands the keyboard back to the page (v34); the `show` tool's
  // reveal does not — the reader may be typing.
  const followCitation = useCallback(
    (target: number, rects: PdfRect[] | null, notice?: string, secondPage?: RevealedCitation["secondPage"]) => {
      revealCitation(target, rects, notice, secondPage);
      focusReader();
    },
    [revealCitation],
  );
  // The assistant's `show` tool turns the view the way a citation chip does (v33).
  useEffect(() => {
    registerRevealAction((page, rects, secondPage) => revealCitation(page, rects, undefined, secondPage));
    return () => registerRevealAction(null);
  }, [revealCitation]);
  const seedComposer = useDraftSeed(composerDraft, setComposerDraft);
  const askAboutSelection = useCallback(
    (text: string) => {
      const insert = text.trim();
      if (!insert) return;
      seedComposer(insert);
      if (s.assistant.open) {
        setFocusComposerNonce((n) => n + 1);
      } else {
        setMarginFocusNonce((n) => n + 1);
      }
    },
    [s.assistant.open, seedComposer],
  );

  useEffect(() => {
    if (focusComposerNonce === 0) return;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => chatRef.current?.focusComposer()));
    return () => cancelAnimationFrame(id);
  }, [focusComposerNonce]);

  const openableRecents = openableRecentFiles(s.library.recentFiles);

  // Pages with no usable text yet — i.e. what a whole-document scan would send
  // to the vision model, and therefore bill for.
  const unscannedPages = doc ? unscannedAsOf(doc.path, doc.pages) : 0;
  const [scanAllPrompt, setScanAllPrompt] = useState<number | null>(null);
  // With local OCR on, "scan all" reads locally first and bills only the rest.
  const scanAllKey = ocrEnabled() ? "preview.scanAllConfirmLocal" : "preview.scanAllConfirm";

  const requestScanAll = useCallback(() => {
    if (!doc) return;
    const count = pendingIndexPages(doc.path).length;
    if (count === 0) {
      showToast(t("toast.scanAllNone"), "default");
      return;
    }
    setScanAllPrompt(count);
  }, [doc, showToast, t]);

  // One way out for everything the app writes (16.0): what can be written is
  // read when the dialog opens, since findings and marks change silently.
  const [exportAvailable, setExportAvailable] = useState<ExportAvailability | null>(null);
  const [lastExportAvailable, setLastExportAvailable] = useState<ExportAvailability | null>(null);
  const openExport = useCallback(() => {
    if (!doc) return;
    const findings = activeFindings(doc.path);
    const marks = getMarks(doc.path);
    const next: ExportAvailability = {
      report: findings.length > 0 || marks.length > 0,
      pdf: doc.kind === "pdf" && (findings.some((f) => f.pages.length > 0) || marks.length > 0),
      pdfDoc: doc.kind === "pdf",
      chat: agent.messages.list.length > 0,
    };
    setExportAvailable(next);
    setLastExportAvailable(next);
  }, [doc, agent.messages.list.length]);
  const runExport = useCallback(
    (choice: ExportChoice, options: { includeText: boolean }) => {
      if (choice === "report") void s.assistant.exports.report(options);
      else if (choice === "pdf") void s.assistant.exports.annotatedPdf();
      else void s.assistant.exports.chat();
    },
    [s.assistant.exports],
  );

  // The core loop from the palette (v32): the Record, keep the latest answer, the report.
  const openRecord = useCallback(() => {
    setPanelTab("record");
    setAssistantOpen(true, false);
  }, [setAssistantOpen]);
  // Print (39.0): the system viewer prints; say where the document went, or why it did not.
  const printOpenDocument = useCallback(() => {
    if (!doc || doc.kind !== "pdf") return;
    void printDocument(doc.path).then((r) =>
      showToast(r.ok ? t("toast.printOpened") : t("toast.printFailed", { reason: r.reason }), r.ok ? "default" : "error"),
    );
  }, [doc, showToast, t]);
  const onKept = useCallback(
    (count: number) => {
      if (count > 0) showToast(t("record.kept"), "default");
    },
    [showToast, t],
  );

  const { commands, paletteOpen, setPaletteOpen } = useAppCommands({
    activeDocName: doc?.name ?? null,
    activeDocPath: doc?.path ?? null,
    activeDocIsPdf: doc?.kind === "pdf",
    messages: agent.messages.list,
    busy: agentBusy,
    agentOpen: s.assistant.open,
    totalPages: doc?.totalPages ?? 1,
    onOpenDocument: s.library.openFileDialog,
    onOpenSettings: overlays.openSettings,
    onToggleAgent: () => setAssistantOpen(!s.assistant.open),
    onClearChat: overlays.openClearConfirm,
    onPrint: printOpenDocument,
    onOpenExport: openExport,
    onOpenRecord: openRecord,
    onKept,
  });

  useEffect(() => {
    if (paletteOpen) setPaletteEverOpened(true);
  }, [paletteOpen]);

  // The macOS menu bar runs the same commands (v34; src-tauri/src/app_menu.rs).
  useNativeMenu({ commands, openPalette: () => setPaletteOpen(true), openLibrary: overlays.toggleLibrary });
  useRecentMenu(s.library.recentFiles, (path) => void s.library.openPath(path));
  // The Dock icon / taskbar button shows a run (46.0).
  useRunAttention(agentBusy);


  // Global composer focus shortcuts (29.0): ⌘L / Ctrl+L anywhere, or `/` when
  // reading with no text input focused and no modal open.
  useEffect(() => {
    if (!doc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isOverlayOpen()) return;
      const isModL =
        isCommandKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l";
      const isSlash =
        !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "/" && !isTypingTarget(e.target);
      if (!isModL && !isSlash) return;
      e.preventDefault();
      // In the Living Margin `/` asks in the margin; ⌘L brings the panel, for now (P1).
      if (isSlash && !s.assistant.open) {
        setMarginFocusNonce((n) => n + 1);
        return;
      }
      if (!s.assistant.open) s.assistant.setOpen(true, false);
      if (panelTab === "record") {
        setPanelTab("chat");
      }
      setFocusComposerNonce((n) => n + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, s.assistant, panelTab]);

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
  const gotoMessage = useCallback(
    (id: string) => {
      setPanelTab("chat");
      setAssistantOpen(true, false);
      // The panel mounts when it opens (v34), so the row may take a few frames to exist.
      let tries = 0;
      const find = () => {
        if (!focusMessageRow(id) && (tries += 1) < 30) requestAnimationFrame(find);
      };
      requestAnimationFrame(find);
    },
    [setAssistantOpen],
  );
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
  const marginColumnActive = Boolean(doc && !s.assistant.open);
  const marginPath = marginColumnActive && doc ? doc.path : null;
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

  const marginStarter = useMemo(() => buildSmartStarters(doc, s.document.page, doc?.totalPages, t)[0], [doc, s.document.page, t]);
  const marginReply = useMemo(() => {
    if (!doc || s.assistant.open || !marginSessionActive) return null;
    const onPage = marginNotes?.get(s.document.page);
    return marginReplyFor(agent.messages.list, {
      dismissedId: dismissedMarginReplyId,
      streaming: agentBusy,
      hasCardOnPage: (id) => onPage?.some((n) => n.messageId === id) ?? false,
    });
  }, [
    doc,
    s.assistant.open,
    marginSessionActive,
    agent.messages.list,
    dismissedMarginReplyId,
    marginNotes,
    s.document.page,
    agentBusy,
  ]);
  const onSubmitMargin = useCallback(
    (text: string) => {
      setMarginSessionActive(true);
      setDismissedMarginReplyId(null);
      if (!conn.canUseAgent) {
        // Not connected: the panel is where the question waits and Settings is offered.
        setComposerDraft(text);
        s.assistant.setOpen(true, false);
        if (chatRef.current) chatRef.current.submitQuestion(text);
        else pendingPanelQuestionRef.current = text;
        return;
      }
      void sendFromMargin(text);
    },
    [conn.canUseAgent, s.assistant, sendFromMargin],
  );
  const hasMessages = settledMessages.length > 0;
  const marginAsk = useMemo(
    () =>
      s.assistant.open
        ? undefined
        : {
            draft: composerDraft,
            busy: agentBusy,
            progress: agent.run.progress,
            errorMessage: agent.run.errorMessage,
            onDismissError: agent.run.clearError,
            reply: marginReply,
            onDismissReply: marginReply
              ? () => setDismissedMarginReplyId(marginReply.messageId)
              : undefined,
            onRevealCitation: followCitation,
            placeholder: hasMessages ? undefined : marginStarter,
            focusNonce: marginFocusNonce,
            onDraftChange: setComposerDraft,
            onSubmit: onSubmitMargin,
            onStop: agent.run.stop,
          },
    [
      s.assistant.open,
      composerDraft,
      agentBusy,
      agent.run.progress,
      agent.run.errorMessage,
      agent.run.clearError,
      agent.run.stop,
      marginReply,
      followCitation,
      hasMessages,
      marginStarter,
      marginFocusNonce,
      onSubmitMargin,
    ],
  );
  // A margin answer whose card lands below the fold is brought into view (37.0).
  // Only this turn's answer: a question that failed before any reply ends on the user message.
  const lastMessage = agent.messages.list[agent.messages.list.length - 1];
  const marginAnswerId =
    marginColumnActive && marginSessionActive && lastMessage?.role === "assistant" ? lastMessage.id : null;
  useRevealSettledAnswer(marginAnswerId, agentBusy);

  // The header's slot, and the chrome it draws (tabs + overflow actions).
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const workspaceChrome = useMemo(
    () => ({
      slot: headerSlot,
      panelTab,
      setPanelTab,
      recordCount,
      agentOpen: s.assistant.open,
      hasMessages: agent.messages.list.length > 0,
      busy: agentBusy || loading || s.document.chatLoading,
      onOpenExport: openExport,
      onClearChat: overlays.openClearConfirm,
      onToggleAgent: () => setAssistantOpen(!s.assistant.open),
      // The rail's two jobs, in the header since v34: the file name opens the library, ⋯ has Settings.
      libraryOpen: overlays.libraryOpen,
      onOpenLibrary: overlays.toggleLibrary,
      onOpenSettings: overlays.openSettings,
      onOpenPalette: () => setPaletteOpen(true),
    }),
    [
      headerSlot,
      overlays.libraryOpen,
      overlays.toggleLibrary,
      overlays.openSettings,
      panelTab,
      recordCount,
      s.assistant.open,
      setAssistantOpen,
      agent.messages.list.length,
      agentBusy,
      loading,
      s.document.chatLoading,
      openExport,
      overlays.openClearConfirm,
      setPaletteOpen,
    ],
  );

  return (
    <div className="app v3">
      {(paletteOpen || paletteEverOpened) && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            commands={commands}
            onClose={() => setPaletteOpen(false)}
          />
        </Suspense>
      )}
      {lastExportAvailable !== null && (
        <Suspense fallback={null}>
          <ExportDialog
            open={exportAvailable !== null}
            available={exportAvailable ?? lastExportAvailable}
            busy={agentBusy}
            onExport={runExport}
            onClose={() => setExportAvailable(null)}
          />
        </Suspense>
      )}
      <Modal
        open={s.document.passwordPrompt.path !== null}
        onClose={s.document.passwordPrompt.cancel}
        overlayClassName="palette-root"
        className="palette-panel export-panel"
        tone="elevated"
        ariaLabel={t("errors.pdfUnlockAction")}
        initialFocus={passwordInputRef}
      >
        <form
          className="password-unlock-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!passwordDraft) return;
            void s.document.passwordPrompt.unlock(passwordDraft);
          }}
        >
          <p className="password-unlock-prompt">{t("errors.pdfPasswordPrompt")}</p>
          <Input
            ref={passwordInputRef}
            type="password"
            size="md"
            value={passwordDraft}
            placeholder={t("errors.pdfPasswordPlaceholder")}
            aria-label={t("errors.pdfPasswordPlaceholder")}
            onChange={(e) => setPasswordDraft(e.target.value)}
          />
          {s.document.passwordPrompt.wrongPassword && (
            <p className="password-unlock-error" role="alert">
              {t("errors.pdfPasswordWrong")}
            </p>
          )}
          <div className="confirm-bar-actions">
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={s.document.passwordPrompt.cancel}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={!passwordDraft || s.document.passwordPrompt.submitting}
            >
              {t("errors.pdfUnlockAction")}
            </Button>
          </div>
        </form>
      </Modal>
      <DropOverlay visible={s.document.dragging} />
      <LoadingOverlay
        visible={loading}
        progress={s.document.progress ?? { stage: "opening", message: "load.opening", percent: 0 }}
      />
      {s.document.fileError.message && (
        <FileErrorBanner
          message={s.document.fileError.message}
          onDismiss={s.document.fileError.clear}
        />
      )}
      <ToastViewport />

      <ConfirmDialog
        open={overlays.clearConfirmOpen}
        danger
        message={t("agent.clearConfirm")}
        confirmLabel={t("agent.clear")}
        onConfirm={() => {
          void s.assistant.clearChat();
          overlays.closeClearConfirm();
        }}
        onCancel={overlays.closeClearConfirm}
      />

      <ConfirmDialog
        open={scanAllPrompt !== null}
        message={
          doc && getVisionCallCount(doc.path) > 0
            ? `${t(scanAllKey, { count: scanAllPrompt ?? 0 })} ${t(
                "preview.scanAllUsed",
                { used: getVisionCallCount(doc.path) },
              )}`
            : t(scanAllKey, { count: scanAllPrompt ?? 0 })
        }
        confirmLabel={t("preview.scanAllAction")}
        onConfirm={() => {
          if (doc) {
            const started = indexWholeDocument(doc.path);
            if (started > 0) showToast(t("toast.scanAllStarted", { count: started }), "default");
          }
          setScanAllPrompt(null);
        }}
        onCancel={() => setScanAllPrompt(null)}
      />

      {(overlays.libraryOpen || libraryEverOpened) && (
        <Suspense fallback={null}>
          <RecentFilesDrawer
            open={overlays.libraryOpen}
            recentFiles={openableRecents}
            activePath={doc?.path ?? null}
            opening={loading}
            onClose={overlays.closeLibrary}
            onOpenFile={() => {
              overlays.closeLibrary();
              s.library.openFileDialog();
            }}
            onOpenRecent={(path, targetPage) => void s.library.openPath(path, targetPage)}
            onRemoveRecent={(path) => void s.library.removeRecent(path)}
          />
        </Suspense>
      )}

      {(s.assistant.shell.settingsOpen || settingsEverOpened) && (
        <Suspense fallback={null}>
          <SettingsDrawer
            open={s.assistant.shell.settingsOpen}
            onClose={overlays.closeSettings}
            assistantConfigured={conn.hasApiKey}
            settingsReady={conn.settingsReady}
            onReindexDoc={s.document.reindex}
            onPreferencesSaved={async () => {
              await prefs.refreshPrefs();
            }}
            onScanAllPages={requestScanAll}
            onTestResult={(message, ok) => showToast(message, ok ? "success" : "error")}
            onSaveError={() => showToast(t("settings.saveFailed"), "error")}
            sessionOnlyKeys={conn.sessionOnlyKeys}
            onSetupDone={() => {
              if (!s.document.doc) s.library.openFileDialog();
            }}
          />
        </Suspense>
      )}

      <div className="v3-main">
        {!doc ? (
          <WelcomeView
            recentFiles={openableRecents}
            canUseAgent={conn.canUseAgent}
            hasApiKey={conn.hasApiKey}
            agentToolsSupported={conn.agentToolsSupported}
            opening={loading}
            onOpenFile={s.library.openFileDialog}
            onOpenSample={() => void s.library.openSample()}
            onOpenRecent={s.library.openPath}
            onConfigureApi={overlays.openSettings}
            onOpenSettings={overlays.openSettings}
            connected={conn.canUseAgent && conn.settingsReady}
          />
        ) : (
          <WorkspaceChromeProvider value={workspaceChrome}>
            <SearchScopeProvider value={searchScope}>
              <div className={`v3-workspace ${s.assistant.open ? "" : "agent-hidden"}`}>
                {/* The one header draws here (PreviewToolbar portals into it):
                    it spans both columns, which is what makes it one strip. */}
                <div className="workspace-header-slot" ref={setHeaderSlot} />
                <div className="v3-columns">
                  <Suspense fallback={<PanelFallback />}>
                    <PreviewPane
                      doc={doc}
                      page={s.document.page}
                      onPageChange={s.document.setPage}
                      prefsRevision={prefs.prefsRevision}
                      onOpenAiSettings={overlays.openSettings}
                      onAskAboutSelection={askAboutSelection}
                      selectedFindingId={revealedFindingId}
                      onSelectFinding={setRevealedFindingId}
                      selectedMarkId={selectedMarkId}
                      onSelectMark={setSelectedMarkId}
                      revealedCitation={revealedCitation}
                      citations={citedPages}
                      notes={marginNotes}
                      marginColumn={!s.assistant.open}
                      marginAsk={marginAsk}
                      onRevealMessage={gotoMessage}
                      onReadRest={requestScanAll}
                    />
                  </Suspense>

                  {s.assistant.open && (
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
                    className={`chat-column ${s.assistant.open ? "" : "chat-column-hidden"}${
                      panelDragging ? " chat-column-dragging" : ""
                    }`}
                    style={s.assistant.open ? { width: s.assistant.shell.resize.width } : undefined}
                    aria-hidden={!s.assistant.open}
                  >
                    <Suspense fallback={<PanelFallback />}>
                      {/* Mounted only while the column shows (v34): closed, the margin asks through
                          the session's own send, and a hidden panel no longer re-renders per token. */}
                      {s.assistant.open && (
                        <ChatPanel
                          ref={bindChatRef}
                          doc={doc}
                          page={s.document.page}
                          agent={agent}
                          connection={conn}
                          session={{ loading, chatLoading: s.document.chatLoading }}
                          composerDraft={composerDraft}
                          onComposerDraftChange={setComposerDraft}
                          panel={{ tab: panelTab, setTab: setPanelTab, revision: recordRevision }}
                          reveal={{
                            onJumpToPage: jumpToDocumentPage,
                            onRevealFinding: (id, target) => {
                              jumpToDocumentPage(target);
                              setRevealedFindingId(id);
                            },
                            onRevealCitation: followCitation,
                            onSelectMark: (target, id) => {
                              jumpToDocumentPage(target);
                              setSelectedMarkId(id);
                            },
                          }}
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
        )}
      </div>
      {s.agentHost}
    </div>
  );
}

function App() {
  return (
    <ToastProvider>
      <AppContent />
    </ToastProvider>
  );
}

export default App;
