import type { ReaderPlace } from "../features/preview/usePdfViewer";
import type { ReactNode } from "react";
import { registerExporter, type ExportOutcome } from "../lib/export-bridge";
import { useCallback, useEffect, useInsertionEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { docCache } from "../lib/doc-cache";
import { clearQuestionDrafts, flushDrafts, keepQuestionDrafts, loadDrafts } from "../lib/drafts";
import { flushIndexStore, forgetIndexIdentity } from "../lib/index-store";
import { subscribeWriteHealth, unsavedWrites } from "../lib/store-health";
import { clearDocumentIndexState } from "../lib/index-events";
import { isTauriRuntime } from "../lib/runtime";
import {
  addRecentFile,
  getRecentFiles,
  reconcileRecentFiles,
  placeOf,
  removeRecentFile,
  updateRecentProgress,
  type Place,
  type RecentFile,
} from "../lib/recent-files";
import { checkRecentPaths, openSampleDocument, pickDocument } from "../lib/allowed-paths";
import { classifyOpenError, openErrorMessage } from "../lib/open-error";
import { invokeCmd, notePageDrawn } from "../lib/invoke-cmd";
import { flushChat } from "./flush-chat";
import type { DocumentScope } from "../lib/document-scope";
import { documentRuntime, loadDocumentRuntime, sweepChatsWhenIdle, type DocumentRuntime } from "./runtime";
import type { DocAgent } from "../hooks/useDocAgent";
import { useLazyDocAgent } from "./useLazyDocAgent";
import { useConnectionStatus } from "../hooks/useConnectionStatus";
import { useResizeWidth } from "../hooks/useResizeWidth";
import { useTauriFileDrop } from "../hooks/useTauriFileDrop";
import { useOpenPathEvent } from "../hooks/useOpenPathEvent";
import { useI18n } from "../i18n";
import { useToast } from "../hooks/useToast";
import { stampMissingFinishedAt, type PageWiseUIMessage } from "../lib/message-metadata";
import { fileStamp } from "../lib/file-stamp";
import type { LoadedDocument } from "../lib/types";
import type { LoadProgress } from "../lib/load-progress";
import { PreviewPane, Workspace } from "../lazy-panels";
import { flushBeforeExit, registerExitFlush, takeTyped } from "../lib/exit-flush";
import { readingPlaceNow } from "../lib/reading-place";
import type { FoundRecord } from "../lib/document-record";

/** How long closing waits for the stores to save (it was 750 ms; v25 B-07). */
const CLOSE_FLUSH_MS = 3_000;
/** The conversation is saved this long after it last changed, and at least this often while it keeps changing (53.0). */
const AUTOSAVE_MS = 500;
const AUTOSAVE_MAX_MS = 5_000;

// Outside the hook: React Compiler does not read `import()`.
const exporters = () => import("./exports");
const firstView = () => import("../lib/first-view");
const viewer = () => import("../features/preview/usePdfViewer");

function whenIdle(run: () => void): void {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 2_000 });
  else window.setTimeout(run, 300);
}

export type AppPhase = "empty" | "switching" | "ready";

export interface Workbench {
  document: {
    phase: AppPhase;
    doc: LoadedDocument | null;
    page: number;
    setPage: (page: number) => void;
    /** Where on its page the document opens (54.0), and the reader's place now that they have stopped. */
    resume: ReaderPlace | null;
    readTo: (place: ReaderPlace) => void;
    chatLoading: boolean;
    progress: LoadProgress | null;
    reindex: () => void;
    reload: () => void;
    fileError: { message: string | null; clear: () => void };
    passwordPrompt: {
      path: string | null;
      wrongPassword: boolean;
      submitting: boolean;
      unlock: (password: string) => Promise<void>;
      cancel: () => void;
    };
    dragging: boolean;
  };
  /**
   * A record the reader has to say something about, of the open document (61.0). `take`: it is this document's, and is
   * put with what there is; false when it could not be done now. `decline`: it is not, and is kept for its own file.
   */
  record: { found: FoundRecord | null; take: () => Promise<boolean>; decline: () => Promise<void> };
  /** Closing the window with work that could not be saved. */
  closeUnsaved: { asking: boolean; stay: () => void; close: () => void };
  library: {
    recentFiles: RecentFile[];
    openFileDialog: () => void;
    openSample: () => void;
    openPath: (path: string) => void;
    removeRecent: (path: string) => Promise<void>;
  };
  assistant: {
    open: boolean;
    /** `remember: false` opens it for now (`/`, ⌘L, "Show in chat"): only the toggle is the reader's preference (P1). */
    setOpen: (open: boolean, remember?: boolean) => void;
    agent: DocAgent;
    connection: ReturnType<typeof useConnectionStatus>;
    clearChat: () => Promise<void>;
    exports: {
      chat: () => Promise<void>;
      report: (options?: { includeText?: boolean }) => Promise<ExportOutcome>;
      annotatedPdf: () => Promise<ExportOutcome>;
    };
    shell: {
      settingsOpen: boolean;
      setSettingsOpen: (open: boolean) => void;
      resize: ReturnType<typeof useResizeWidth>;
    };
  };
  agentHost: ReactNode;
}

type SwitchOptions = {
  forceReload?: boolean;
  silentHotReload?: boolean;
  /** Reopening A after B failed (45.0): B's error stays up. */
  keepFileError?: boolean;
  /** Reopening A after B failed (45.0): A's conversation as it was in memory. */
  restoreMessages?: PageWiseUIMessage[];
};

/** The conversation store is part of the document runtime (47.0): a save loads it if it has not yet. */
function saveChatLazily(...args: Parameters<DocumentRuntime["saveChat"]>): Promise<void> {
  return loadDocumentRuntime().then((rt) => rt.saveChat(...args));
}

function stopIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const err = new Error("Document open aborted");
  err.name = "AbortError";
  throw err;
}

export function useWorkbench(): Workbench {
  const { t, locale } = useI18n();
  const { showToast } = useToast();

  const [phase, setPhase] = useState<AppPhase>("empty");
  const [document, setDocument] = useState<LoadedDocument | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [resume, setResume] = useState<ReaderPlace | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<{
    path: string;
    wrongPassword: boolean;
    submitting: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatHydrateNonce, setChatHydrateNonce] = useState(0);
  const [progress, setProgress] = useState<LoadProgress | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>([]);
  const recentFilesRef = useRef<RecentFile[]>([]);
  const recentsReadRef = useRef<Promise<void> | null>(null);
  const previewPageRef = useRef(1);
  // The reader's own choice, once they make one. Until then the panel follows
  // the document: open on a conversation, closed (the Living Margin) without (v31.1).
  const [agentOpenSaved, setAgentOpenSaved] = useState<boolean | null>(() => {
    try {
      const stored = localStorage.getItem("pagewise.agentOpen");
      return stored === null ? null : stored !== "0";
    } catch {
      return null;
    }
  });
  // Temporary override (`remember: false`, e.g. `/` or "Show in chat"): cleared on document switch (40.0).
  const [agentOpenTransient, setAgentOpenTransient] = useState<boolean | null>(null);
  const [hasConversation, setHasConversation] = useState(false);
  const hasConversationRef = useRef(false);
  const agentOpen = agentOpenTransient ?? agentOpenSaved ?? hasConversation;
  const setAgentOpen = useCallback((open: boolean, remember = true) => {
    if (remember) {
      setAgentOpenTransient(null);
      setAgentOpenSaved(open);
      try {
        localStorage.setItem("pagewise.agentOpen", open ? "1" : "0");
      } catch {
        // Ignore storage errors in restricted contexts.
      }
    } else {
      setAgentOpenTransient(open);
    }
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const epochRef = useRef(0);
  const documentRef = useRef<LoadedDocument | null>(null);
  const loadingRef = useRef(false);
  /**
   * A silent hot reload never sets `loading` (nothing on screen changes), so
   * mirroring `loading` alone reset the ref to false on every render while one
   * was in flight, and the guards that read it let a second open through
   * (v31 R-12).
   */
  const silentLoadRef = useRef(false);
  const queuedOpenPathRef = useRef<string | null>(null);
  const queuedOpenOptionsRef = useRef<SwitchOptions | undefined>(
    undefined,
  );
  const notifiedStampRef = useRef<string | null>(null);
  const pendingExternalStampRef = useRef<{ path: string; stamp: string } | null>(null);
  /** Content its file has had since the open document was read (61.0): what is saved meanwhile is saved under it. */
  const newContentRef = useRef<{ path: string; identity: string } | null>(null);
  const identityNow = useCallback((doc: LoadedDocument | null) => (doc && newContentRef.current?.path === doc.path ? newContentRef.current.identity : doc?.identity), []);
  /** A record the reader is asked about, of the document it was found for. */
  const [foundRecord, setFoundRecord] = useState<{ path: string; found: FoundRecord } | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  /** When a close was refused because work was not saved (v25 B-07). */
  // The window was asked to close and some work could not be saved: the reader says which (52.0).
  const [closeUnsaved, setCloseUnsaved] = useState(false);
  const closeAskedRef = useRef(false);
  const closingRef = useRef(false);
  const updateToastRef = useRef<() => void>(() => {});
  /** Encrypted PDFs the reader unlocked this session: their exports are not encrypted (v31 R-14). */
  const unlockedPathsRef = useRef(new Set<string>());
  const chatHydrateRef = useRef<{ path: string; messages: PageWiseUIMessage[] } | null>(null);
  const scopeRef = useRef<DocumentScope | null>(null);

  const chatId = document?.path ?? "pagewise-local";
  const { agent, agentHost } = useLazyDocAgent(chatId, phase !== "empty" || loading);
  const agentSetMessagesRef = useRef(agent.messages.set);
  const agentRef = useRef(agent);
  const messagesRef = useRef(agent.messages.list);
  const connection = useConnectionStatus();
  const resize = useResizeWidth();

  useEffect(() => {
    const read = getRecentFiles().then((files) => {
      setRecentFiles(files);
      recentFilesRef.current = files;
      return files;
    });
    recentsReadRef.current = read.then(() => {}, () => {});
    void read
      .then(async (files) => {
        const statuses = await checkRecentPaths(files.map((f) => f.path));
        const statusMap = new Map(
          files.map((f, i) => [f.path, statuses[i] ?? ("denied" as const)]),
        );
        const kept = await reconcileRecentFiles(statusMap);
        setRecentFiles(kept);
        // Not now: it needs the runtime chunk, which the cold boot leaves for idle time (47.1.0).
        sweepChatsWhenIdle();
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    return docCache.subscribe((path) => {
      if (documentRef.current?.path !== path) return;
      const fresh = docCache.get(path);
      if (fresh) setDocument(fresh);
    });
  }, []);

  const hydratedMessagesRef = useRef<unknown>(null);

  useEffect(() => {
    const pending = chatHydrateRef.current;
    if (!pending || document?.path !== pending.path || chatId !== pending.path) return;
    hydratedMessagesRef.current = pending.messages;
    agentSetMessagesRef.current(pending.messages);
    chatHydrateRef.current = null;
    setChatLoading(false);
  }, [document?.path, chatId, chatHydrateNonce]);

  const saveTimerRef = useRef<number | undefined>(undefined);
  /** When the oldest change not handed to a save was made; 0 when there is none. */
  const unsavedSinceRef = useRef(0);
  const savedQuestionRef = useRef<string | undefined>(undefined);

  const flushChatNow = useCallback(
    () =>
      flushChat({
        waitForStreamIdle: () => agent.run.waitForIdle(),
        stop: () => agent.run.stop(),
        getPath: () => documentRef.current?.path,
        getIdentity: () => identityNow(documentRef.current),
        getMessages: () => messagesRef.current,
        clearAutosave: () => {
          unsavedSinceRef.current = 0;
          if (saveTimerRef.current !== undefined) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = undefined;
          }
        },
        saveChat: saveChatLazily,
      }),
    [agent, identityNow],
  );
  const flushChatNowRef = useRef(flushChatNow);

  useEffect(() => {
    if (!document?.path || agent.messages.list.length === 0) return;
    if (agent.messages.list === hydratedMessagesRef.current) {
      unsavedSinceRef.current = 0;
      return;
    }
    if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
    const last = agent.messages.list[agent.messages.list.length - 1];
    const asked = last?.role === "user" && last.id !== savedQuestionRef.current;
    unsavedSinceRef.current ||= Date.now();
    const wait = asked ? 0 : Math.max(0, Math.min(AUTOSAVE_MS, unsavedSinceRef.current + AUTOSAVE_MAX_MS - Date.now()));
    saveTimerRef.current = window.setTimeout(() => {
      unsavedSinceRef.current = 0;
      const path = documentRef.current?.path;
      const msgs = messagesRef.current;
      // A question asked again has its old answer, and the turns after it, out of the transcript until the
      // new one is whole: the saved copy keeps them until then (53.0).
      if (!path || msgs.length === 0 || agentRef.current.run.isReplacing()) return;
      if (asked) savedQuestionRef.current = last.id;
      void saveChatLazily(path, msgs, identityNow(documentRef.current)).catch((e) => {
        if (import.meta.env.DEV) console.warn("[session] autosave failed", e);
      });
    }, wait);
    return () => {
      if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
    };
    // `busy` too: a change held back while a question was asked again is saved when that ends.
  }, [document?.path, agent.messages.list, agent.run.busy, identityNow]);

  useEffect(() => {
    if (passwordTarget || fileError) notePageDrawn(false);
  }, [passwordTarget, fileError]);

  const recordProgress = useCallback(
    async (path: string, page: number, totalPages: number, lastTop?: number) => {
      const talked = hasConversationRef.current;
      const identity = documentRef.current?.path === path ? documentRef.current.identity : undefined;
      try {
        const [rt, { loadZoom }] = await Promise.all([loadDocumentRuntime(), viewer()]);
        const rated = rt.trustedFindings(path);
        const updated = await updateRecentProgress(path, {
          lastPage: Math.max(1, Math.round(page)),
          opens: { zoom: loadZoom(identity, path), talked },
          ...(lastTop === undefined ? {} : { lastTop }),
          ...(totalPages > 0 ? { totalPages } : {}),
          findingCount: rated.length,
          openCount: rated.filter((r) => rt.TRUST_DOUBTFUL.has(r.trust)).length,
          ...(identity ? { identity: identityNow(documentRef.current) } : {}),
        });
        setRecentFiles(updated);
      } catch {
        // Best-effort library metadata.
      }
    },
    [identityNow],
  );

  /** The open document's place: where the scroll settled, or where it is when the document is left before that (55.0). */
  const savePlace = useCallback(
    async (place: ReaderPlace | null = readingPlaceNow()) => {
      const doc = documentRef.current;
      if (doc) await recordProgress(doc.path, place?.page ?? previewPageRef.current, doc.totalPages, place ? Math.round(place.topFraction * 1e4) / 1e4 : undefined);
    },
    [recordProgress],
  );
  // Stop and save before the app goes away: a window close, or an in-place
  // update's restart (exit-flush.ts). True once nothing is left unsaved.
  useEffect(
    () =>
      registerExitFlush(async (reason) => {
        let finished = false;
        try {
          agent.run.stop();
          const typed = takeTyped();
          // Without the runtime no document was ever open: there is no record, mark or OCR write to wait for.
          const rt = documentRuntime();
          const saving = Promise.allSettled([
            typed,
            flushChatNowRef.current(),
            flushDrafts(),
            flushIndexStore(),
            savePlace(),
            firstView().then((m) => m.noteFirstView()),
            ...(rt ? [rt.flushFindings(), rt.flushMarks(), rt.flushOcrService()] : []),
          ]).then(() => {
            finished = true;
          });
          await Promise.race([saving, new Promise((resolve) => setTimeout(resolve, CLOSE_FLUSH_MS))]);
          // Saved after all, with the question still up: the reader asked to close, so it does (53.0).
          if (!finished && reason === "close") {
            void saving.then(() => {
              if (closeAskedRef.current && unsavedWrites().length === 0) void getCurrentWindow().destroy();
            });
          }
        } catch (e) {
          if (import.meta.env.DEV) console.warn("[session] flush before exit failed", e);
        }
        // A save still running is not one that landed (53.0).
        if (finished && unsavedWrites().length === 0) return true;
        if (reason === "update") updateToastRef.current();
        return false;
      }),
    [],
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    // What could not be saved was, while the question is up (58.0): it says so no more, and the closing it was asked
    // about goes on, by the same way, for anything else to be saved.
    let resuming = false;
    const stopListening = subscribeWriteHealth(() => {
      if (resuming || !closeAskedRef.current || unsavedWrites().length > 0) return;
      resuming = true;
      void flushBeforeExit("close").then((saved) => {
        resuming = false;
        if (saved && closeAskedRef.current && !cancelled) void getCurrentWindow().destroy();
      });
    });
    void (async () => {
      const win = getCurrentWindow();
      const fn = await win.onCloseRequested(async (event) => {
        event.preventDefault();
        // First of all: a page that has hung cannot say this, and is closed without it (`CloseAsked`, lib.rs).
        void invokeCmd("close_heard_cmd").catch(() => {});
        // Pressed again while the save runs, with nothing to see yet: it is waited for, not an answer (54.0).
        if (closingRef.current) return;
        closingRef.current = true;
        const saved = await flushBeforeExit("close").finally(() => (closingRef.current = false));
        // Writes still failing ("Not saved" in the header): a question that stays until it is answered in its
        // own buttons. Closing again only tries the save again: a click meant for the save closed it unsaved.
        if (!saved) {
          closeAskedRef.current = true;
          setCloseUnsaved(true);
          return;
        }
        await win.destroy();
      });
      if (cancelled) {
        fn();
        return;
      }
      unlisten = fn;
    })();
    return () => {
      cancelled = true;
      stopListening();
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const doc = documentRef.current;
    if (!doc || phase !== "ready") return;
    const timer = window.setTimeout(() => {
      void recordProgress(doc.path, previewPage, doc.totalPages);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [previewPage, phase, hasConversation, recordProgress]);

  const readTo = useCallback((place: ReaderPlace) => void savePlace(place), [savePlace]);

  // Subscribed once a document is open: the record's store is part of the runtime (47.0).
  const anyDocument = document !== null;
  useEffect(() => {
    if (!anyDocument) return;
    const bump = (path: string) => {
      const doc = documentRef.current;
      if (!doc || doc.path !== path) return;
      void recordProgress(path, previewPageRef.current, doc.totalPages);
    };
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    void loadDocumentRuntime().then(
      (rt) => {
        if (!disposed) unsubscribe = rt.subscribeFindings(bump);
      },
      () => {},
    );
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [anyDocument, recordProgress]);

  // Queued until the one under way ends; by then it is the latest.
  const switchDocumentRef = useRef<(path: string, options?: SwitchOptions) => Promise<void>>(async () => {});
  const switchDocument = useCallback(
    async (path: string, options?: SwitchOptions) => {
      if (loadingRef.current) {
        queuedOpenPathRef.current = path;
        queuedOpenOptionsRef.current = options;
        loadAbortRef.current?.abort();
        return;
      }

      const prev = documentRef.current;
      if (!options?.forceReload && prev?.path === path) return;

      const myEpoch = ++epochRef.current;
      const prevPath = prev?.path ?? null;
      const prevPage = previewPageRef.current;
      const prevStamp = notifiedStampRef.current;
      const wasReload = Boolean(options?.forceReload || prevPath === path);
      const isSilentHotReload = Boolean(options?.silentHotReload && prev && prev.path === path);

      loadAbortRef.current?.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;

      // While its page is still on screen. A note being typed is the document's before the next one is looked up:
      // that may be this file under another name (58.0).
      void takeTyped();
      void savePlace();
      loadingRef.current = true;
      silentLoadRef.current = isSilentHotReload;
      // Reopening A after B failed keeps B's error up: it is why the reader is back on A.
      if (!options?.keepFileError) setFileError(null);
      if (!isSilentHotReload) {
        setPhase("switching");
        setLoading(true);
        setChatLoading(true);
        setProgress({ stage: "opening", message: "load.opening", percent: 0 });
      }

      await agent.run.waitForIdle();
      const messagesToSave = stampMissingFinishedAt([...messagesRef.current], Date.now());
      if (!isSilentHotReload) {
        agent.run.stop();
        agent.run.reset();
      }

      let fastShellMounted = false;
      /**
       * B's fast shell went up over A (45.0), so A's scope — its marks, record,
       * OCR and reading — was closed. A failed or abandoned B then reopens A
       * the ordinary way rather than putting back a document whose state is gone.
       */
      let reopenPrevious = false;

      const restorePreviousSession = () => {
        if (fastShellMounted) {
          fastShellMounted = false;
          scopeRef.current?.dispose();
          scopeRef.current = null;
          docCache.remove?.(path);
          if (prev && prev.path !== path) {
            reopenPrevious = true;
            // An open the reader asked for meanwhile wins; otherwise A comes back.
            if (!queuedOpenPathRef.current) {
              queuedOpenPathRef.current = prev.path;
              // A's conversation as it was in memory, not as stored: the save on the way
              // to B may have failed, and the disk copy would then lose its newest turns.
              queuedOpenOptionsRef.current = {
                keepFileError: true,
                ...(messagesToSave.length > 0 ? { restoreMessages: messagesToSave } : {}),
              };
            }
            notifiedStampRef.current = null;
            // The state too, not only the ref: a render while A's save is awaited would copy
            // B back into the ref, and the queued open would then take B for already open.
            setDocument(null);
            documentRef.current = null;
            setPhase("switching");
            setChatLoading(true);
            return;
          }
        }
        // A previous document means the runtime has loaded: it was open.
        const rt = documentRuntime();
        if (prev && rt) {
          if (!scopeRef.current) {
            scopeRef.current = rt.createDocumentScope(prev.path);
          }
          if (!docCache.get(prev.path)) {
            docCache.set?.(prev);
          }
          if (wasReload) {
            // What the reload tore down before it failed (v31 R-08): the OCR
            // pages, the background reading and the PDF
            // render, which now reads the snapshot the restored text is from.
            if (prev.identity) void rt.restoreOcr(prev.path, prev.identity, prev.stamp);
            rt.pinPdfSnapshot(prev.path, prev.stamp);
            rt.clearPdfCache(prev.path);
            rt.scheduleIndex(docCache.get(prev.path) ?? prev);
          }
          notifiedStampRef.current = prevStamp;
          setDocument(prev);
          documentRef.current = prev;
          // The reader went on reading and asking while it reloaded: the page and the conversation are theirs (54.0).
          if (isSilentHotReload) {
            setPhase("ready");
            return;
          }
          setPreviewPage(prevPage);
          chatHydrateRef.current = { path: prev.path, messages: messagesToSave };
          setChatHydrateNonce((n) => n + 1);
          agentSetMessagesRef.current(messagesToSave);
          messagesRef.current = messagesToSave;
          setPhase("ready");
        } else {
          notifiedStampRef.current = null;
          setPreviewPage(1);
          setDocument(null);
          documentRef.current = null;
          chatHydrateRef.current = null;
          setPhase("empty");
        }
        setChatLoading(false);
      };

      let savePrevPromise: Promise<void> = Promise.resolve();
      if (prevPath) {
        // Nothing to keep is never written over what is stored: a chat that failed to read shows as empty,
        // and clearing one removes it on its own path (v31.2).
        if (messagesToSave.length > 0) {
          savePrevPromise = saveChatLazily(prevPath, messagesToSave, identityNow(prev)).catch((e) => {
            if (import.meta.env.DEV) console.warn("[session] save chat on switch failed", e);
          });
        }
        if (prevPath === path) await savePrevPromise;
      }

      // Start warming the PreviewPane chunk in parallel with preflight/open so
      // first document open pays zero lazy-chunk waterfall after `loadDocument` (29.0).
      void PreviewPane.preload().catch(() => {});
      void Workspace.preload().catch(() => {});
      // The document code too (47.0): usually already fetched while the app sat idle.
      const runtimePromise = loadDocumentRuntime();
      runtimePromise.catch(() => {});

      // Evict cached PDF proxy, OCR/indexing state, and runs BEFORE in-place reload so
      // `getPdfOutline`, `restoreOcr`, and `scheduleIndex` never read pre-edit state (28.0 / 30.0).
      const reloadRt = wasReload ? documentRuntime() : null;
      if (reloadRt) {
        reloadRt.cancelIndex(path);
        reloadRt.forgetOcr(path);
        reloadRt.forgetFigureText(path);
        clearDocumentIndexState(path);
        forgetIndexIdentity(path);
        reloadRt.clearSearchFoldCache();
        reloadRt.clearPdfCache(path);
      }

      type PreflightStores = {
        messages: PageWiseUIMessage[];
        findings: Awaited<ReturnType<DocumentRuntime["loadFindings"]>> | null;
      };
      let earlyStoresPromise: Promise<PreflightStores> | null = null;

      let dropCheck = () => {};
      const open = async () => {
        try {
          const rt = await runtimePromise;
          stopIfAborted(controller.signal);
          // The document the app was started with can be here before the list that says where it was left (54.0).
          await recentsReadRef.current;
          let remembered: Place | undefined = options?.forceReload ? undefined : recentFilesRef.current.find((f) => f.path === path && f.lastPage);
          let rememberedPage = options?.forceReload ? previewPageRef.current : (remembered?.lastPage ?? 1);
          // Off the list, there without its place, or under a name it had before (59.0): by its content, which only opening it tells.
          const placeByContent = async (identity: string) => {
            remembered = await placeOf(path, identity).catch(() => undefined);
            return (rememberedPage = remembered?.lastPage ?? 1);
          };
          const resumeOn = (page: number) =>
            setResume(remembered?.lastTop && page === remembered.lastPage ? { page, topFraction: remembered.lastTop } : null);
          const staged = await rt.loadDocument(
            path,
            (p) => {
              if (epochRef.current === myEpoch) setProgress(p);
            },
            controller.signal,
            {
              deferCache: true,
              isReload: wasReload,
              initialPage: remembered || options?.forceReload ? Math.max(1, rememberedPage) : placeByContent,
              deferAnnotations: true,
              deferScheduleIndex: true,
              onPreflight: ({ stamp, identity }) => {
                dropCheck = rt.checkRecord(path, identity);
                void rt.restoreChecklistTask(path, identity);
                if (wasReload) {
                  if (identity) newContentRef.current = { path, identity };
                  void rt.followContent(path, identity);
                  return;
                }
                earlyStoresPromise = Promise.all([
                  rt.loadChat(path, identity)
                    .then((m) => m as PageWiseUIMessage[])
                    .catch((e) => {
                      if (import.meta.env.DEV) console.warn("[session] chat history load failed", e);
                      return [] as PageWiseUIMessage[];
                    }),
                  rt.loadMarks(path, identity, stamp).then((m) => (void rt.restoreEvidence(path), m), () => []),
                  rt.loadFindings(path, identity, stamp).then((f) => (void rt.restoreEvidence(path), f), () => []),
                  loadDrafts(path, identity),
                ]).then(([messages, , findings]) => ({ messages, findings }));
              },
              onFastShell: (fastDoc) => {
                // B's first frame without waiting for its whole text (45.0, S2). Until 45.0 this
                // happened only from the empty state: a switch from A kept A on screen until B was
                // fully extracted — seconds on a long book. A is closed here; if B then fails,
                // `restorePreviousSession` reopens A. A reload keeps its own path (the same file).
                if (epochRef.current !== myEpoch || controller.signal.aborted || wasReload) {
                  return;
                }
                // An unlocked A keeps the old way: closing its scope ends its password session,
                // and a failed B could then only bring A back by asking for the password again.
                if (prev && unlockedPathsRef.current.has(prev.path)) return;
                fastShellMounted = true;
                scopeRef.current?.dispose();
                scopeRef.current = rt.createDocumentScope(fastDoc.path);
                const committedFast = rt.commitLoadedDocument(fastDoc, { deferScheduleIndex: true });
                notifiedStampRef.current = committedFast.stamp ?? null;
                const resumeFast =
                  rememberedPage > 1 && rememberedPage <= committedFast.totalPages
                    ? rememberedPage
                    : 1;
                setPreviewPage(resumeFast);
                resumeOn(resumeFast);
                // The ref too: B's text can arrive before React renders this, and the success path
                // reads the ref as where the reader is in B.
                previewPageRef.current = resumeFast;
                setDocument(committedFast);
                setPhase("ready");
              },
            },
          );

          if (epochRef.current !== myEpoch) return;

          // Before anything kept under this name is read: another document may have been saved there (61.0).
          let left = false;
          const another = await rt.settleRecord(staged, async () => {
            if (!isSilentHotReload) return;
            agent.run.stop();
            await agent.run.waitForIdle();
            window.clearTimeout(saveTimerRef.current);
            if (messagesRef.current.length > 0) await saveChatLazily(path, messagesRef.current, identityNow(prev));
            // From here on it is not this document's: nothing that is saved or sent may have it.
            left = true;
            agent.run.reset();
            messagesRef.current = [];
          }, isSilentHotReload);
          if (epochRef.current !== myEpoch) return;

          let messages: PageWiseUIMessage[] = messagesToSave;
          let preloadedFindings: Awaited<ReturnType<DocumentRuntime["loadFindings"]>> | null = null;
          if (!isSilentHotReload || another || left) {
            messages = [];
            if (earlyStoresPromise) {
              const resolved = await (earlyStoresPromise as Promise<PreflightStores>);
              messages = resolved.messages;
              // Parked since, they are not this document's.
              preloadedFindings = another ? null : resolved.findings;
            } else {
              try {
                await loadDrafts(path, staged.identity);
                messages = (await rt.loadChat(path, staged.identity)) as PageWiseUIMessage[];
              } catch (e) {
                if (import.meta.env.DEV) console.warn("[session] chat history load failed", e);
              }
            }
          }

          if (options?.restoreMessages && !another) messages = options.restoreMessages;
          if (!isSilentHotReload) keepQuestionDrafts(path, messages.map((m) => m.id));

          stopIfAborted(controller.signal);
          if (epochRef.current !== myEpoch) return;

          if (!fastShellMounted && !isSilentHotReload) {
            scopeRef.current?.dispose();
            scopeRef.current = null;
          }

          const doc = rt.commitLoadedDocument(staged, { deferScheduleIndex: true });
          notifiedStampRef.current = doc.stamp ?? null;
          pendingExternalStampRef.current = null;
          newContentRef.current = null;
          if (!fastShellMounted && !scopeRef.current) {
            scopeRef.current = rt.createDocumentScope(doc.path);
          }
          const findings =
            preloadedFindings ??
            (
              await Promise.all([
                rt.loadMarks(doc.path, doc.identity, doc.stamp).then((m) => (void rt.restoreEvidence(doc.path), m)),
                rt.loadFindings(doc.path, doc.identity, doc.stamp).then((f) => (void rt.restoreEvidence(doc.path), f)),
              ])
            )[1];
          // Seeded once per sample fingerprint, not whenever its record is empty:
          // a reader who deleted the seeds must not see them return (v42.1).
          const seeded = findings.length === 0
            ? rt.seedSampleFindings(doc.path, doc.stamp ?? "", locale, doc.pages, doc.identity).catch(() => 0)
            : Promise.resolve(0);
          void seeded.then(() => rt.prewarmPlacements(doc.path, rt.getFindings(doc.path)));
          if (!isSilentHotReload || another || left) {
            chatHydrateRef.current = { path: doc.path, messages };
            setChatHydrateNonce((n) => n + 1);
            setHasConversation(messages.length > 0);
            if (!wasReload) setAgentOpenTransient(null);
          }
          setDocument(docCache.get(doc.path) ?? doc);
          // A recompile that lost pages keeps the reader at the end, not page 1 (v31 R-13).
          // Where the reader went in the fast shell stands: it is not undone when the text arrives.
          const resumeAt = wasReload
            ? Math.min(Math.max(1, isSilentHotReload ? previewPageRef.current : rememberedPage), Math.max(1, doc.totalPages))
            : fastShellMounted
              ? Math.min(Math.max(1, previewPageRef.current), Math.max(1, doc.totalPages))
              : rememberedPage > 1 && rememberedPage <= doc.totalPages
              ? rememberedPage
              : 1;
          if (!isSilentHotReload || resumeAt !== previewPageRef.current) {
            setPreviewPage(resumeAt);
          }
          if (!fastShellMounted && !wasReload) resumeOn(resumeAt);
          setPhase("ready");
          rt.recordOpened(doc);
          whenIdle(() => {
            const live = () => epochRef.current === myEpoch;
            if (!live()) return;
            void rt
              .replacedRecord(doc.path)
              .then(async (found) => found ?? (live() ? rt.lostRecord(docCache.get(doc.path) ?? doc) : null))
              .then((found) => live() && setFoundRecord(found && { path: doc.path, found }), () => {});
          });

          // Start background OCR/vision sweep after first paint settles so Page 1
          // canvas + text layer never compete with background worker startup (29.0).
          const startSweep = () => {
            if (epochRef.current !== myEpoch) return;
            const liveDoc = docCache.get(doc.path) ?? doc;
            rt.scheduleIndex(liveDoc, { startPage: resumeAt });
          };
          if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(() => {
              window.setTimeout(startSweep, 48);
            });
          } else {
            startSweep();
          }

          try {
            const recent = await addRecentFile({
              path: doc.path,
              name: doc.name,
              kind: doc.kind,
              totalPages: doc.totalPages,
              identity: doc.identity,
            });
            if (epochRef.current === myEpoch) setRecentFiles(recent);
          } catch {
            // Recents failure never aborts an already-opened document.
          }
          if (isSilentHotReload) {
            showToast(t("toast.fileChangedOnDisk"), "default");
          } else if (resumeAt > 1 && !options?.forceReload) {
            // A plain open says nothing (53.0): the header names the file, and the toast lay over the ask bar.
            showToast(t("toast.resumedAt", { page: resumeAt }), "success");
          }
        } catch (e) {
          if (epochRef.current !== myEpoch) return;
          if (e instanceof Error && e.name === "AbortError") {
            restorePreviousSession();
            // A is read back from disk: its conversation must be there first.
            if (reopenPrevious) await savePrevPromise;
            return;
          }
          if (classifyOpenError(e)?.kind === "encrypted") {
            setPasswordTarget({ path, wrongPassword: false, submitting: false });
            restorePreviousSession();
            if (reopenPrevious) await savePrevPromise;
            if (!prev) setDocument(null);
            return;
          }
          const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
          const msg =
            openErrorMessage(e, t) ?? (raw.startsWith("errors.") ? t(raw) : raw || t("load.failed"));
          setFileError(msg);
          restorePreviousSession();
          if (reopenPrevious) await savePrevPromise;
          if (!prev) {
            setDocument(null);
          }
        }
      };
      await open().finally(() => {
        dropCheck();
        if (epochRef.current === myEpoch) {
          setLoading(false);
          loadingRef.current = false;
          silentLoadRef.current = false;
          setProgress(null);
          if (loadAbortRef.current === controller) {
            loadAbortRef.current = null;
          }
          const queued = queuedOpenPathRef.current;
          const queuedOpts = queuedOpenOptionsRef.current;
          queuedOpenPathRef.current = null;
          queuedOpenOptionsRef.current = undefined;
          if (
            queued &&
            (queuedOpts?.forceReload ||
              queued !== documentRef.current?.path ||
              (wasReload && queued === path))
          ) {
            void switchDocumentRef.current(queued, {
              ...queuedOpts,
              ...(wasReload && queued === path ? { forceReload: true } : {}),
            });
          }
        }
      });
    },
    [agent, identityNow, locale, savePlace, showToast, t],
  );

  // What runs later reads these. Written before any other effect of the render they come from, not while rendering:
  // React Compiler leaves alone a hook that writes a ref then.
  useInsertionEffect(() => {
    recentFilesRef.current = recentFiles;
    previewPageRef.current = previewPage;
    hasConversationRef.current = hasConversation;
    documentRef.current = document;
    loadingRef.current = loading || silentLoadRef.current;
    updateToastRef.current = () => showToast(t("toast.updateUnsaved"), "error");
    agentSetMessagesRef.current = agent.messages.set;
    agentRef.current = agent;
    messagesRef.current = agent.messages.list;
    flushChatNowRef.current = flushChatNow;
    switchDocumentRef.current = switchDocument;
  });

  const reload = useCallback(() => {
    const cur = documentRef.current;
    if (!cur || loadingRef.current) return;
    void switchDocument(cur.path, { forceReload: true });
  }, [switchDocument]);

  const unlockEncryptedPdf = useCallback(
    async (password: string) => {
      if (!passwordTarget || passwordTarget.submitting) return;
      const targetPath = passwordTarget.path;
      setPasswordTarget({ path: targetPath, wrongPassword: false, submitting: true });
      try {
        (await loadDocumentRuntime()).clearPdfCache(targetPath);
        await invokeCmd<void>("unlock_pdf_cmd", { path: targetPath, password });
        unlockedPathsRef.current.add(targetPath);
        setPasswordTarget(null);
        // A reload only of the document already open: another one opens at its own page (v31.2).
        await switchDocument(targetPath, { forceReload: documentRef.current?.path === targetPath });
      } catch {
        setPasswordTarget({ path: targetPath, wrongPassword: true, submitting: false });
      }
    },
    [passwordTarget, switchDocument],
  );

  const cancelPasswordPrompt = useCallback(() => {
    setPasswordTarget(null);
  }, []);

  // Option A (30.0): Silent zero-flash live hot-reload when the open document
  // changes on disk while the assistant is idle; if an AI stream is running,
  // hold the current snapshot steady (`expectedStamp` lock) and hot-reload as
  // soon as the stream finishes.
  const handleExternalModification = useCallback(
    (targetPath: string, freshStamp: string) => {
      const cur = documentRef.current;
      if (!cur || cur.path !== targetPath || phase !== "ready" || loadingRef.current || !cur.stamp) {
        return;
      }
      if (!freshStamp || freshStamp === cur.stamp) return;
      if (agent.run.isBusy()) {
        if (pendingExternalStampRef.current?.stamp !== freshStamp) {
          // Now, not when the answer is done: by then the file may have another name.
          void loadDocumentRuntime()
            .then((rt) => rt.followContent(cur.path))
            .then((identity) => {
              if (identity && documentRef.current?.path === cur.path && documentRef.current.stamp === cur.stamp) newContentRef.current = { path: cur.path, identity };
            })
            .catch(() => {});
        }
        pendingExternalStampRef.current = { path: cur.path, stamp: freshStamp };
        if (notifiedStampRef.current !== freshStamp) {
          notifiedStampRef.current = freshStamp;
          showToast(t("toast.fileChangedOnDisk"), "default", {
            label: t("toast.reloadAction"),
            onClick: () => {
              pendingExternalStampRef.current = null;
              // Only the document the toast was about: another opened since stays as it is (v31.2).
              if (documentRef.current?.path === cur.path) void switchDocument(cur.path, { forceReload: true, silentHotReload: true });
            },
          });
        }
        return;
      }
      if (notifiedStampRef.current === freshStamp) return;
      notifiedStampRef.current = freshStamp;
      pendingExternalStampRef.current = null;
      void switchDocument(cur.path, { forceReload: true, silentHotReload: true });
    },
    [agent.run, phase, showToast, switchDocument, t],
  );

  useEffect(() => {
    const pending = pendingExternalStampRef.current;
    const cur = documentRef.current;
    if (!pending || !cur || cur.path !== pending.path || phase !== "ready" || loadingRef.current) {
      return;
    }
    if (agent.run.isBusy()) return;
    pendingExternalStampRef.current = null;
    if (pending.stamp !== cur.stamp) {
      void switchDocument(cur.path, { forceReload: true, silentHotReload: true });
    }
  }, [agent.run, agent.run.status, phase, switchDocument]);

  useEffect(() => {
    const onFocus = () => {
      const cur = documentRef.current;
      if (!cur || phase !== "ready" || loadingRef.current || !cur.stamp) return;
      void fileStamp(cur.path)
        .then((freshStamp) => {
          if (freshStamp) handleExternalModification(cur.path, freshStamp);
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    let disposed = false;
    let unlistenWatch: (() => void) | null = null;
    if (isTauriRuntime()) {
      void listen<{ path?: string; stamp?: string }>("pagewise://document-modified", (ev) => {
        if (disposed) return;
        const modPath = typeof ev.payload?.path === "string" ? ev.payload.path : "";
        const modStamp = typeof ev.payload?.stamp === "string" ? ev.payload.stamp : "";
        if (modPath && modStamp) handleExternalModification(modPath, modStamp);
      }).then(
        (fn) => {
          if (disposed) fn();
          else unlistenWatch = fn;
        },
        () => {},
      );
    }
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
      unlistenWatch?.();
    };
  }, [handleExternalModification, phase]);

  // The watcher follows what is on screen (v31 R-07): re-armed with the
  // committed document's stamp whenever one is ready — after an open, a reload
  // or a restore. A change that arrived while a load was in flight was dropped
  // here and already counted as seen in Rust; re-arming makes it a change again.
  const watchedPath = phase === "ready" ? document?.path : undefined;
  const watchedStamp = phase === "ready" ? document?.stamp : undefined;
  useEffect(() => {
    if (!isTauriRuntime() || !watchedPath || !watchedStamp) return;
    void invokeCmd("watch_document_cmd", { path: watchedPath, stamp: watchedStamp }).catch(() => {});
  }, [watchedPath, watchedStamp]);

  // The window's document (47.0): on macOS the title bar's proxy icon is this file —
  // drag it, or ⌘-click the title for its folders. Cleared when no document is open.
  const windowPath = document?.path ?? null;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invokeCmd("set_window_document", { path: windowPath }).catch(() => {});
  }, [windowPath]);

  const openPath = useCallback((path: string) => void switchDocument(path), [switchDocument]);

  const openSample = useCallback(() => {
    if (loadingRef.current) return;
    void openSampleDocument()
      .then((samplePath) => switchDocument(samplePath))
      .catch((e: unknown) => {
        const msg = openErrorMessage(e, t) ?? t("load.failed");
        setFileError(msg);
      });
  }, [switchDocument, t]);

  const removeRecent = useCallback(async (path: string) => {
    const updated = await removeRecentFile(path);
    setRecentFiles(updated);
  }, []);

  const openFileDialog = useCallback(() => {
    if (loadingRef.current) return;
    void (async () => {
      const selected = await pickDocument().catch((e: unknown) => {
        const msg = openErrorMessage(e, t);
        if (msg) showToast(msg, "error");
        return null;
      });
      if (selected) void switchDocument(selected);
    })();
  }, [switchDocument, showToast, t]);

  const { isDragging } = useTauriFileDrop(
    (paths) => {
      const docPath = paths[0];
      if (docPath) void switchDocument(docPath);
    },
    (names) => {
      showToast(t("errors.unsupportedDropped", { name: names.join(", ") }), "error");
    },
  );

  useOpenPathEvent(
    (path) => {
      void switchDocument(path);
    },
    (reason) => {
      const msg = openErrorMessage(reason, t) ?? reason;
      if (msg) setFileError(msg);
    },
  );

  const reindex = useCallback(() => {
    const path = documentRef.current?.path;
    if (!path) return;
    const rt = documentRuntime();
    if (!rt) return;
    const pages = rt.reindexDocument(path);
    if (pages === 0) {
      showToast(t("toast.reindexNothingToDo"), "default");
      return;
    }
    showToast(t("toast.reindexStarted", { pages }), "default");
  }, [showToast, t]);

  const setPage = useCallback((page: number) => {
    if (!Number.isFinite(page)) return;
    const total = documentRef.current?.totalPages ?? 0;
    const target = Math.max(1, Math.round(page));
    setPreviewPage(total > 0 ? Math.min(total, target) : target);
  }, []);

  const clearChat = useCallback(async () => {
    const doc = documentRef.current;
    if (!doc) return;
    if (saveTimerRef.current !== undefined) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = undefined;
    }
    agent.messages.clear();
    clearQuestionDrafts(doc.path);
    setHasConversation(false);
    await (await loadDocumentRuntime()).clearChat(doc.path);
  }, [agent]);

  const asked = foundRecord && foundRecord.path === document?.path ? foundRecord.found : null;
  const takeRecord = useCallback(async () => {
    const doc = documentRef.current;
    if (!doc || !asked || agent.run.isBusy() || loadingRef.current) return false;
    const rt = await loadDocumentRuntime();
    // What was asked since the document opened goes after what is taken.
    await flushChatNow();
    if (documentRef.current?.path !== doc.path || !(await rt.takeRecord(asked, { ...doc, identity: identityNow(doc) }))) return false;
    const messages = (await rt.loadChat(doc.path, identityNow(doc))) as PageWiseUIMessage[];
    if (documentRef.current?.path !== doc.path) return true;
    setFoundRecord(null);
    chatHydrateRef.current = { path: doc.path, messages };
    setChatHydrateNonce((n) => n + 1);
    setHasConversation(messages.length > 0);
    return true;
  }, [agent, asked, flushChatNow, identityNow]);
  const declineRecord = useCallback(async () => {
    const doc = documentRef.current;
    if (!doc || !asked) return;
    const rt = await loadDocumentRuntime();
    if (asked.kind === "changed") {
      // It is on the screen until now: saved as the other's, and then this document begins with nothing (62.0).
      agent.run.stop();
      await agent.run.waitForIdle();
      await flushChatNow();
      if (documentRef.current?.path !== doc.path) return;
      agent.run.reset();
      messagesRef.current = [];
    }
    setFoundRecord(null);
    await rt.declineRecord(asked, { ...doc, identity: identityNow(doc) });
    if (asked.kind !== "changed" || documentRef.current?.path !== doc.path) return;
    await Promise.all([rt.loadMarks(doc.path, identityNow(doc), doc.stamp), rt.loadFindings(doc.path, identityNow(doc), doc.stamp)]);
    chatHydrateRef.current = { path: doc.path, messages: [] };
    setChatHydrateNonce((n) => n + 1);
    setHasConversation(false);
  }, [agent, asked, flushChatNow, identityNow]);

  const revealAction = useCallback(
    (savedPath: string) => ({
      label: t("toast.revealFile"),
      // Through Rust's allowlist (47.1.0): the plugin's unscoped reveal is not granted.
      onClick: () => void invokeCmd("reveal_document_cmd", { path: savedPath }).catch(() => {}),
    }),
    [t],
  );

  // The messages through their ref (60.0): a callback renewed with the conversation kept the one before it,
  // and with that, in the built bundle, the text of every document opened since the start.
  const exportChat = useCallback(async () => {
    const doc = documentRef.current;
    const messages = messagesRef.current;
    if (!doc || messages.length === 0) {
      showToast(t("toast.noMessages"), "error");
      return;
    }
    await (await exporters()).exportConversation(doc, messages, { t, locale, showToast, revealAction });
  }, [locale, revealAction, showToast, t]);

  const exportReport = useCallback(
    async (options: { includeText?: boolean } = {}): Promise<ExportOutcome> => {
      const doc = documentRef.current;
      if (!doc) return "unavailable";
      return (await exporters()).exportRecord(doc, () => documentRef.current, options, { t, locale, showToast, revealAction });
    },
    [locale, revealAction, showToast, t],
  );

  const exportAnnotatedPdf = useCallback(async (): Promise<ExportOutcome> => {
    const doc = documentRef.current;
    if (!doc || doc.kind !== "pdf") return "unavailable";
    const unlocked = () => unlockedPathsRef.current.has(doc.path);
    try {
      return await (await exporters()).exportAnnotatedCopy(doc, unlocked, { t, locale, showToast, revealAction });
    } catch (e) {
      if (import.meta.env.DEV) console.warn("[export] annotated PDF failed", e);
      showToast(openErrorMessage(e, t) ?? t("toast.exportFailed"), "error");
      return "failed";
    }
  }, [locale, revealAction, showToast, t]);

  useEffect(
    () =>
      registerExporter((kind, options) =>
        kind === "report" ? exportReport(options) : exportAnnotatedPdf(),
      ),
    [exportReport, exportAnnotatedPdf],
  );

  return {
    document: {
      phase,
      doc: document,
      page: previewPage,
      setPage,
      resume,
      readTo,
      chatLoading,
      progress,
      reindex,
      reload,
      fileError: { message: fileError, clear: () => setFileError(null) },
      passwordPrompt: {
        path: passwordTarget?.path ?? null,
        wrongPassword: passwordTarget?.wrongPassword ?? false,
        submitting: passwordTarget?.submitting ?? false,
        unlock: unlockEncryptedPdf,
        cancel: cancelPasswordPrompt,
      },
      dragging: isDragging,
    },
    library: {
      recentFiles,
      openFileDialog,
      openSample,
      openPath,
      removeRecent,
    },
    assistant: {
      open: agentOpen,
      setOpen: setAgentOpen,
      agent,
      connection,
      clearChat,
      exports: {
        chat: exportChat,
        report: exportReport,
        annotatedPdf: exportAnnotatedPdf,
      },
      shell: {
        settingsOpen,
        setSettingsOpen,
        resize,
      },
    },
    agentHost,
    record: { found: asked, take: takeRecord, decline: declineRecord },
    closeUnsaved: {
      asking: closeUnsaved,
      stay: () => {
        closeAskedRef.current = false;
        setCloseUnsaved(false);
      },
      close: () => void getCurrentWindow().destroy(),
    },
  };
}
