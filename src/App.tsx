import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ToastProvider, useToast } from "./hooks/useToast";
import { subscribeStoreProblem, subscribeStoreUnreadable, subscribeWriteHealth } from "./lib/store-health";
import { BACKED_UP_STORES, restoreStoreFile } from "./lib/atomic-store";
import { PREFERENCES_FILE } from "./lib/preferences";
import { splitQuote, withQuote } from "./lib/quoted-draft";
import { useWorkbench } from "./session/useWorkbench";
import { useI18n } from "./i18n";
import { canInstallInPlace, getRelease, markReleaseOffered, releaseToOffer } from "./lib/update-check";
import { resolveAppVersion } from "./lib/app-version";
import { isTauriRuntime } from "./lib/runtime";
import { DropOverlay } from "./components/DropOverlay";
import { LoadingOverlay } from "./components/LoadingOverlay";
import { ToastViewport } from "./components/ToastViewport";
import { Button } from "./components/ui/Button";
import { Input } from "./components/ui/Field";
import { Modal } from "./components/ui/Modal";
import { WelcomeView } from "./components/WelcomeView";
import { FileErrorBanner } from "./components/FileErrorBanner";
import { ConfirmDialog } from "./components/overlays/ConfirmDialog";
import { LinkConfirm } from "./components/overlays/LinkConfirm";
import type { ExportAvailability, ExportChoice } from "./components/ExportDialog";
import { useAppCommands } from "./hooks/useAppCommands";
import { printDocument } from "./lib/print-document";
import { useWorkbenchOverlays } from "./hooks/useWorkbenchOverlays";
import { useWorkbenchPrefs } from "./hooks/useWorkbenchPrefs";
import { openableRecentFiles } from "./lib/recent-files";
import { warmPanels, Workspace } from "./lazy-panels";
import { warmPdfJs } from "./lib/pdf-loader";
import { documentRuntime } from "./session/runtime";
import { subscribeReclaimedSteer } from "./lib/agent-steering";
import { focusReader, previewJumpToPage, registerRevealAction } from "./lib/preview-actions";
import { isOverlayOpen, isTypingTarget } from "./lib/shortcut-guards";
import { useDraftSeed } from "./hooks/useDraftSeed";
import { useChatSend, type SendOptions } from "./hooks/useChatSend";
import { useNativeMenu } from "./hooks/useNativeMenu";
import { useMenuLabels } from "./hooks/useMenuLabels";
import { useRecentMenu } from "./hooks/useRecentMenu";
import { useRunAttention } from "./hooks/useRunAttention";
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
  const [passwordDraft, setPasswordDraft] = useState("");

  const doc = s.document.doc;
  // Taken off `s.assistant` once: a callback calling `s.assistant.setOpen(…)`
  // depends, to the compiler, on all of `s.assistant`.
  const setAssistantOpen = s.assistant.setOpen;
  const agent = s.assistant.agent;
  const conn = s.assistant.connection;
  const agentBusy = agent.run.busy;
  const loading = s.document.phase === "switching";

  useEffect(() => {
    setComposerDraft("");
    setRevealedFindingId(null);
    setSelectedMarkId(null);
    setRevealedCitation(null);
  }, [doc?.path]);

  // The window's title names the document (v34): the Window menu, the Dock and Mission Control read it.
  // The document's code, once this window's first screen is drawn and not in its way (48.0).
  useEffect(() => {
    warmPdfJs();
    warmPanels();
  }, []);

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
          // The preferences are replaced by the next change, not kept (v47 review).
          store.damaged && store.file === PREFERENCES_FILE ? t("toast.preferencesUnreadable") : t("toast.storeUnreadable", { file: store.file }),
          "error",
          // The marks and the record keep a last good copy (38.0): one press puts it back and reloads.
          store.damaged && BACKED_UP_STORES.includes(store.file)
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
  const { send: sendFromMargin, retry: retryFromMargin } = useChatSend({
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

  const setDocumentPage = s.document.setPage;
  const jumpToDocumentPage = useCallback(
    (target: number) => {
      if (!previewJumpToPage(target)) setDocumentPage(target);
    },
    [setDocumentPage],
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
      // A passage goes over the question, in place of the one before it (52.0); any other seed, into it.
      const { quote } = splitQuote(insert);
      if (quote) setComposerDraft((prev) => withQuote(quote, splitQuote(prev).rest));
      else seedComposer(insert);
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

  const [scanAllPrompt, setScanAllPrompt] = useState<number | null>(null);
  // The document runtime has loaded whenever a document is open (47.0): it opened it.
  const runtime = doc ? documentRuntime() : null;
  // With local OCR on, "scan all" reads locally first and bills only the rest.
  const scanAllKey = runtime?.ocrEnabled() ? "preview.scanAllConfirmLocal" : "preview.scanAllConfirm";
  const visionCallsSoFar = doc && runtime ? runtime.getVisionCallCount(doc.path) : 0;

  const requestScanAll = useCallback(() => {
    const rt = documentRuntime();
    if (!doc || !rt) return;
    const count = rt.pendingIndexPages(doc.path).length;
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
    const rt = documentRuntime();
    if (!doc || !rt) return;
    const findings = rt.activeFindings(doc.path);
    const marks = rt.getMarks(doc.path);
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
  useMenuLabels(t);
  // The Dock icon / taskbar button shows a run (46.0).
  useRunAttention(agentBusy);

  const openPalette = useCallback(() => setPaletteOpen(true), [setPaletteOpen]);
  const submitMargin = useCallback(
    (text: string, opts?: SendOptions): Promise<boolean> => {
      // A relay's next part is not the reader's question: it does not wait in the composer.
      if (!conn.canUseAgent && opts?.fromComposer === false) return Promise.resolve(false);
      if (!conn.canUseAgent) {
        // Not connected: the panel is where the question waits and Settings is offered.
        setComposerDraft(text);
        setAssistantOpen(true, false);
        if (chatRef.current) chatRef.current.submitQuestion(text);
        else pendingPanelQuestionRef.current = text;
        return Promise.resolve(false);
      }
      return sendFromMargin(text, opts);
    },
    [conn.canUseAgent, setAssistantOpen, sendFromMargin],
  );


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

  return (
    <div className="app">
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
          <p className="password-unlock-prompt">
            <strong>{s.document.passwordPrompt.path?.split(/[\\/]/).pop()}</strong>
            <br />
            {t("errors.pdfPasswordPrompt")}
          </p>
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

      <LinkConfirm />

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
        open={s.closeUnsaved.asking}
        danger
        message={t("toast.closeUnsaved")}
        confirmLabel={t("common.close")}
        onConfirm={s.closeUnsaved.close}
        onCancel={s.closeUnsaved.stay}
      />

      <ConfirmDialog
        open={scanAllPrompt !== null}
        message={
          visionCallsSoFar > 0
            ? `${t(scanAllKey, { count: scanAllPrompt ?? 0 })} ${t(
                "preview.scanAllUsed",
                { used: visionCallsSoFar },
              )}`
            : t(scanAllKey, { count: scanAllPrompt ?? 0 })
        }
        confirmLabel={t("preview.scanAllAction")}
        onConfirm={() => {
          const rt = documentRuntime();
          if (doc && rt) {
            const started = rt.indexWholeDocument(doc.path);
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
            onOpenRecent={s.library.openPath}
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
          <Suspense fallback={<PanelFallback />}>
            <Workspace
              s={s}
              doc={doc}
              prefsRevision={prefs.prefsRevision}
              overlays={overlays}
              composerDraft={composerDraft}
              onComposerDraftChange={setComposerDraft}
              panelTab={panelTab}
              setPanelTab={setPanelTab}
              revealedFindingId={revealedFindingId}
              setRevealedFindingId={setRevealedFindingId}
              selectedMarkId={selectedMarkId}
              setSelectedMarkId={setSelectedMarkId}
              revealedCitation={revealedCitation}
              askAboutSelection={askAboutSelection}
              jumpToDocumentPage={jumpToDocumentPage}
              followCitation={followCitation}
              bindChatRef={bindChatRef}
              submitMargin={submitMargin}
              retryMargin={retryFromMargin}
              marginFocusNonce={marginFocusNonce}
              requestScanAll={requestScanAll}
              openExport={openExport}
              openPalette={openPalette}
            />
          </Suspense>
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
