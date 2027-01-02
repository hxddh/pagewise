// @vitest-environment jsdom
import { act, render, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "../lib/types";
import type { PageWiseUIMessage } from "../lib/message-metadata";

const loadDocumentMock = vi.fn();
const commitLoadedDocumentMock = vi.fn((staged: LoadedDocument) => staged);
const loadChatMock = vi.fn();
const saveChatMock = vi.fn(async (..._args: unknown[]) => undefined);

/** The window's close handler, as the hook registered it, and what closing does. */
let closeHandler: ((e: { preventDefault: () => void }) => Promise<void>) | null = null;
const destroyMock = vi.fn(async () => undefined);
let unsaved: string[] = [];
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (fn: typeof closeHandler) => {
      closeHandler = fn;
      return () => undefined;
    },
    onFocusChanged: async () => () => undefined,
    destroy: destroyMock,
  }),
}));
const saveHeard = new Set<() => void>();
vi.mock("../lib/store-health", () => ({
  unsavedWrites: () => unsaved,
  subscribeWriteHealth: (fn: () => void) => (saveHeard.add(fn), () => void saveHeard.delete(fn)),
}));
vi.mock("../lib/load-document", () => ({
  loadDocument: (...args: unknown[]) => loadDocumentMock(...args),
  commitLoadedDocument: (staged: LoadedDocument) => commitLoadedDocumentMock(staged),
}));
vi.mock("../lib/doc-cache", () => ({
  docCache: {
    get: () => undefined,
    subscribe: () => () => undefined,
  },
}));
vi.mock("../lib/mark-store", () => ({
  flushMarks: vi.fn(async () => undefined),
  getMarks: () => [],
  loadMarks: vi.fn(async () => []),
  subscribeMarks: () => () => undefined,
}));
vi.mock("../lib/finding-store", () => ({
  flushFindings: vi.fn(async () => undefined),
  getFindings: () => [],
  loadFindings: vi.fn(async () => []),
  subscribeFindings: () => () => undefined,
}));
vi.mock("../lib/index-store", () => ({ flushIndexStore: vi.fn(async () => undefined), forgetIndexIdentity: vi.fn() }));
vi.mock("../lib/ocr/ocr-service", () => ({
  flushOcrService: vi.fn(async () => undefined),
  forgetOcr: vi.fn(),
  restoreOcr: vi.fn(async () => []),
}));
vi.mock("../lib/ocr/figure-text", () => ({ forgetFigureText: vi.fn() }));
vi.mock("../lib/citation-check", () => ({ checkCitation: vi.fn() }));
vi.mock("../lib/finding-anchors", () => ({
  clearFindingAnchors: vi.fn(),
  prewarmPlacements: vi.fn(async () => undefined),
}));
vi.mock("../lib/agent-record-context", () => ({ trustedFindings: () => [] }));
vi.mock("../lib/recent-files", () => ({
  addRecentFile: vi.fn(async () => []),
  getRecentFiles: vi.fn(async () => []),
  placeOf: vi.fn(async () => undefined),
  reconcileRecentFiles: vi.fn(async () => []),
  removeRecentFile: vi.fn(async () => []),
  updateRecentProgress: vi.fn(async () => []),
}));
vi.mock("../lib/allowed-paths", () => ({
  checkRecentPaths: vi.fn(async () => []),
  openSampleDocument: vi.fn(async () => "/sample.pdf"),
  pickDocument: vi.fn(async () => null),
}));
vi.mock("../lib/invoke-cmd", () => ({ invokeCmd: vi.fn(async () => undefined), notePageDrawn: vi.fn() }));
vi.mock("../lib/pdf", () => ({ clearPdfCache: vi.fn(), pinPdfSnapshot: vi.fn() }));
vi.mock("../document/index-queue", () => ({ reindexDocument: vi.fn(), cancelIndex: vi.fn(), scheduleIndex: vi.fn() }));
vi.mock("../chat/persist", () => ({
  clearChat: vi.fn(async () => undefined),
  loadChat: (...args: unknown[]) => loadChatMock(...args),
  restoreChecklistTask: vi.fn(async () => undefined),
  sweepChatFiles: vi.fn(async () => undefined),
  clearEncrypted: vi.fn(async () => undefined),
  saveChat: (...args: unknown[]) => saveChatMock(...args),
}));
vi.mock("../lib/document-scope", () => ({
  createDocumentScope: () => ({ dispose: vi.fn() }),
}));
const agentState = vi.hoisted(() => ({ busy: false, replacing: false }));
const diskStamp = vi.hoisted(() => ({ value: "", identity: "" }));
const record = vi.hoisted(() => ({ another: false, found: null as unknown, take: vi.fn(async () => true), decline: vi.fn(async () => undefined) }));
vi.mock("../lib/document-record", () => ({
  followContent: vi.fn(async (_path: string, known?: string) => known ?? diskStamp.identity),
  checkRecord: vi.fn(() => () => undefined),
  settleRecord: vi.fn(async (_doc: unknown, leave?: () => Promise<void>) => (record.another && (await leave?.()), record.another)),
  recordOpened: vi.fn(),
  recordKept: vi.fn(async () => undefined),
  replacedRecord: vi.fn(async () => (record.another ? record.found : null)),
  lostRecord: vi.fn(async () => record.found),
  takeRecord: record.take,
  declineRecord: record.decline,
}));
vi.mock("../lib/file-stamp", () => ({ fileStamp: vi.fn(async () => diskStamp.value) }));
vi.mock("../hooks/useDocAgent", async () => {
  const React = await import("react");
  return {
    warmDocAgentInIdle: vi.fn(),
    useDocAgent: (chatId: string) => {
      const [list, setList] = React.useState<PageWiseUIMessage[]>([]);
      return {
        messages: {
          list,
          set: setList,
          clear: () => setList([]),
        },
        run: {
          status: "ready" as const,
          error: undefined,
          errorMessage: undefined,
          progress: null,
          busy: agentState.busy,
          isBusy: () => agentState.busy,
          isReplacing: () => agentState.replacing,
          send: async () => true,
          edit: async () => true,
          regenerate: async () => true,
          stop: () => undefined,
          steer: () => false,
          waitForIdle: async () => true,
          clearError: () => undefined,
          reset: () => setList([]),
          abort: () => undefined,
        },
        history: {
          settling: false,
          chatId,
        },
      };
    },
  };
});
vi.mock("../hooks/useConnectionStatus", () => ({
  useConnectionStatus: () => ({ state: "ready", label: "m", provider: "deepseek", refresh: vi.fn() }),
}));
vi.mock("../hooks/useResizeWidth", () => ({
  useResizeWidth: () => ({ width: 420, dragging: false, startResize: vi.fn() }),
}));
vi.mock("../hooks/useTauriFileDrop", () => ({ useTauriFileDrop: () => false }));
vi.mock("../hooks/useOpenPathEvent", () => ({ useOpenPathEvent: () => undefined }));
vi.mock("../i18n", () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: "en" }) };
});
const showToastMock = vi.fn();
vi.mock("../hooks/useToast", () => ({
  useToast: () => ({ showToast: showToastMock }),
}));
vi.mock("../lib/export-annotated", () => ({
  evidenceAnnotations: vi.fn(async () => [{ page: 1 }]),
  marksLeftOut: vi.fn(() => 0),
  saveAnnotatedPdfWithPath: vi.fn(async () => ({ count: 2, path: "/out/a-annotated.pdf" })),
}));

import { onTakeTyped } from "../lib/exit-flush";
import { useWorkbench, type Workbench } from "./useWorkbench";

function makeDoc(path: string, name: string): LoadedDocument {
  return {
    path,
    name,
    kind: "pdf",
    totalPages: 4,
    pages: [],
    stamp: `stamp-${name}`,
    identity: `fnv1a64:0000000000000001:100`,
    outline: [],
    links: [],
    figures: [],
  };
}

// The hook loads these when it first opens a document. Loaded here, the first test waits for the opening, not for them.
beforeAll(async () => {
  await Promise.all([import("./document-runtime"), import("../lib/first-view"), import("../features/preview/usePdfViewer")]);
});

describe("useWorkbench document switch recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("restores phase, chatLoading, and current chat when a queued open re-targets the already-open document", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const historyA: PageWiseUIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "First question" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "First answer" }] },
    ];

    let startedB: (() => void) | null = null;
    const bStartedPromise = new Promise<void>((resolve) => {
      startedB = resolve;
    });

    loadDocumentMock.mockImplementation(
      (path: string, _onProgress: unknown, signal?: AbortSignal) => {
        if (path === "/a.pdf") return Promise.resolve(docA);
        return new Promise<LoadedDocument>((_resolve, reject) => {
          startedB?.();
          signal?.addEventListener(
            "abort",
            () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        });
      },
    );
    loadChatMock.mockImplementation(async (path: string) => (path === "/a.pdf" ? historyA : []));

    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }

    render(<Probe />);

    await act(async () => {
      wb.library.openPath("/a.pdf");
    });

    await waitFor(() => {
      expect(wb.document.phase).toBe("ready");
      expect(wb.document.chatLoading).toBe(false);
      expect(wb.document.doc?.path).toBe("/a.pdf");
      expect(wb.assistant.agent.messages.list).toHaveLength(2);
    });

    // Start opening B, then while B is mid-flight, request A again (e.g. file drop / OS open).
    act(() => {
      wb.library.openPath("/b.pdf");
    });
    await bStartedPromise;
    expect(wb.document.phase).toBe("switching");
    expect(wb.document.chatLoading).toBe(true);

    await act(async () => {
      wb.library.openPath("/a.pdf");
    });

    await waitFor(() => {
      expect(wb.document.phase).toBe("ready");
      expect(wb.document.chatLoading).toBe(false);
      expect(wb.document.doc?.path).toBe("/a.pdf");
      expect(wb.assistant.agent.messages.list.map((m) => m.id)).toEqual(["u1", "a1"]);
    });
  });
});

describe("useWorkbench hot reload (v31)", () => {
  beforeEach(() => {
    cleanup(); // earlier tests' workbenches would hear the same focus event
    diskStamp.value = "";
    vi.clearAllMocks();
    loadChatMock.mockImplementation(async () => []);
  });

  async function openA(doc: LoadedDocument) {
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => {
      wb.library.openPath(doc.path);
    });
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    return () => wb;
  }

  it("puts back what a failed reload tore down: reading, OCR and the render (R-08)", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    loadDocumentMock.mockResolvedValueOnce(docA).mockRejectedValueOnce(new Error("pdf-damaged"));
    const wb = await openA(docA);
    const { scheduleIndex } = await import("../document/index-queue");
    const { restoreOcr } = await import("../lib/ocr/ocr-service");
    const { clearPdfCache } = await import("../lib/pdf");
    const { forgetFigureText } = await import("../lib/ocr/figure-text");
    vi.mocked(scheduleIndex).mockClear();

    await act(async () => {
      wb().document.reload();
    });
    await waitFor(() => expect(wb().document.phase).toBe("ready"));
    expect(wb().document.doc?.stamp).toBe("stamp-a.pdf");
    expect(vi.mocked(scheduleIndex).mock.calls.some(([d]) => (d as LoadedDocument).path === "/a.pdf")).toBe(true);
    expect(vi.mocked(restoreOcr)).toHaveBeenCalledWith("/a.pdf", docA.identity, docA.stamp);
    expect(vi.mocked(forgetFigureText)).toHaveBeenCalledWith("/a.pdf");
    // Torn down before the load, and again on the way back, so the render rereads the restored snapshot.
    expect(vi.mocked(clearPdfCache).mock.calls.filter(([p]) => p === "/a.pdf").length).toBeGreaterThanOrEqual(2);
  });

  it("keeps a reader at the end when a recompile loses the last page (R-13)", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const shorter = { ...docA, totalPages: 3, stamp: "stamp-a2" };
    loadDocumentMock.mockResolvedValueOnce(docA).mockResolvedValueOnce(shorter);
    const wb = await openA(docA);
    act(() => wb().document.setPage(4));
    expect(wb().document.page).toBe(4);
    await act(async () => {
      wb().document.reload();
    });
    await waitFor(() => expect(wb().document.doc?.stamp).toBe("stamp-a2"));
    expect(wb().document.page).toBe(3);
  });

  /** The file changed on disk: the reload that follows by itself, held until `settle`. */
  async function changedOnDisk() {
    const settle = {} as { resolve: (doc: LoadedDocument) => void; reject: (e: Error) => void };
    loadDocumentMock.mockImplementationOnce(() => new Promise((resolve, reject) => Object.assign(settle, { resolve, reject })));
    diskStamp.value = "stamp-a2";
    const before = loadDocumentMock.mock.calls.length;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(loadDocumentMock.mock.calls.length).toBe(before + 1));
    return settle;
  }

  it("keeps the page turned to while a changed file is read again (54.0)", async () => {
    const docA = { ...makeDoc("/a.pdf", "a.pdf"), totalPages: 10 };
    loadDocumentMock.mockResolvedValueOnce(docA);
    const wb = await openA(docA);
    act(() => wb().document.setPage(3));
    const reload = await changedOnDisk();
    act(() => wb().document.setPage(8));
    await act(async () => reload.resolve({ ...docA, stamp: "stamp-a2" }));
    await waitFor(() => expect(wb().document.doc?.stamp).toBe("stamp-a2"));
    expect(wb().document.page).toBe(8);
  });

  it("keeps what was asked, and the page, when that reading fails (54.0)", async () => {
    const docA = { ...makeDoc("/a.pdf", "a.pdf"), totalPages: 10 };
    const turn = (id: string, role: "user" | "assistant") => ({ id, role, parts: [{ type: "text", text: id }] }) as PageWiseUIMessage;
    loadChatMock.mockResolvedValue([turn("u0", "user"), turn("a0", "assistant")]);
    loadDocumentMock.mockResolvedValueOnce(docA);
    const wb = await openA(docA);
    const reload = await changedOnDisk();
    const list = wb().assistant.agent.messages.list;
    await act(async () => wb().assistant.agent.messages.set([...list, turn("u1", "user"), turn("a1", "assistant")]));
    act(() => wb().document.setPage(8));
    await act(async () => reload.reject(new Error("pdf-damaged: half written")));
    await waitFor(() => expect(wb().document.fileError.message).not.toBeNull());
    expect(wb().assistant.agent.messages.list.map((m) => m.id)).toEqual(["u0", "a0", "u1", "a1"]);
    expect(wb().document.page).toBe(8);
    expect(wb().document.phase).toBe("ready");
  });
});

describe("useWorkbench export of an unlocked PDF (v31 R-14)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadChatMock.mockImplementation(async () => []);
  });

  async function exportedToast(unlockFirst: boolean): Promise<string | undefined> {
    const docA = makeDoc("/a.pdf", "a.pdf");
    if (unlockFirst) {
      loadDocumentMock.mockRejectedValueOnce(new Error("pdf-encrypted: PDF requires a password")).mockResolvedValueOnce(docA);
    } else {
      loadDocumentMock.mockResolvedValueOnce(docA);
    }
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => {
      wb.library.openPath("/a.pdf");
    });
    if (unlockFirst) {
      await waitFor(() => expect(wb.document.passwordPrompt.path).toBe("/a.pdf"));
      await act(async () => {
        await wb.document.passwordPrompt.unlock("secret");
      });
    }
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    await act(async () => {
      await wb.assistant.exports.annotatedPdf();
    });
    return showToastMock.mock.calls.map((c) => c[0] as string).find((m) => m.startsWith("toast.annotated"));
  }

  it("says the copy is not password-protected when the PDF was unlocked", async () => {
    expect(await exportedToast(true)).toBe("toast.annotatedExported toast.annotatedUnprotected");
  });

  it("says nothing of the kind for an ordinary PDF", async () => {
    expect(await exportedToast(false)).toBe("toast.annotatedExported");
  });

  it("says how many marks were left out, and not that there was nothing to write when that is all (55.0)", async () => {
    const { evidenceAnnotations, marksLeftOut } = await import("../lib/export-annotated");
    vi.mocked(marksLeftOut).mockReturnValueOnce(3);
    expect(await exportedToast(false)).toBe("toast.annotatedExported toast.annotatedLeftOut");
    cleanup();
    showToastMock.mockClear();
    vi.mocked(marksLeftOut).mockReturnValueOnce(3);
    vi.mocked(evidenceAnnotations).mockResolvedValueOnce([]);
    expect(await exportedToast(false)).toBe("toast.annotatedLeftOut");
    cleanup();
    showToastMock.mockClear();
    vi.mocked(evidenceAnnotations).mockResolvedValueOnce([]);
    expect(await exportedToast(false)).toBe("toast.annotatedNothing");
  });
});

describe("useWorkbench closing the window (v25 B-07, checked in v31)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The windows of the tests before are still mounted, their question up.
    saveHeard.clear();
    unsaved = [];
  });

  let wb!: Workbench;
  async function mount() {
    function Probe() {
      wb = useWorkbench();
      return null;
    }
    render(<Probe />);
    await waitFor(() => expect(closeHandler).not.toBeNull());
    return () => closeHandler!({ preventDefault: () => {} });
  }

  it("closes at once when everything is saved", async () => {
    const close = await mount();
    await act(close);
    expect(destroyMock).toHaveBeenCalledTimes(1);
  });

  it("takes what is still being typed before it saves (56.0)", async () => {
    const order: string[] = [];
    const stop = onTakeTyped(() => order.push("typed"));
    const { flushIndexStore } = await import("../lib/index-store");
    vi.mocked(flushIndexStore).mockImplementationOnce(async () => void order.push("saved"));
    const close = await mount();
    await act(close);
    stop();
    expect(order).toEqual(["typed", "saved"]);
    expect(destroyMock).toHaveBeenCalled();
  });

  it("asks when work is not saved, and closes only on the reader's word (52.0, 54.0)", async () => {
    unsaved = ["chat"];
    const close = await mount();
    await act(close);
    expect(destroyMock).not.toHaveBeenCalled();
    expect(wb.closeUnsaved.asking).toBe(true);
    act(() => wb.closeUnsaved.stay());
    expect(wb.closeUnsaved.asking).toBe(false);
    await act(close);
    expect(wb.closeUnsaved.asking).toBe(true);
    expect(destroyMock).not.toHaveBeenCalled();
    // Closing again is not the answer: it closed the window unsaved.
    await act(close);
    expect(destroyMock).not.toHaveBeenCalled();
    expect(wb.closeUnsaved.asking).toBe(true);
    act(() => wb.closeUnsaved.close());
    expect(destroyMock).toHaveBeenCalledTimes(1);
  });

  it("closes by itself once what it asked about is saved, and not after Stay (58.0)", async () => {
    unsaved = ["chat"];
    const close = await mount();
    await act(close);
    expect(wb.closeUnsaved.asking).toBe(true);
    // Another store saved: the conversation still is not.
    await act(async () => saveHeard.forEach((fn) => fn()));
    expect(destroyMock).not.toHaveBeenCalled();
    act(() => wb.closeUnsaved.stay());
    unsaved = [];
    await act(async () => saveHeard.forEach((fn) => fn()));
    expect(destroyMock).not.toHaveBeenCalled();

    unsaved = ["chat"];
    await act(close);
    unsaved = [];
    await act(async () => saveHeard.forEach((fn) => fn()));
    await waitFor(() => expect(destroyMock).toHaveBeenCalledTimes(1));
  });

  it("does not take a second click on X during the save for an answer (54.0)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { flushIndexStore } = await import("../lib/index-store");
    try {
      vi.mocked(flushIndexStore).mockImplementation(() => new Promise<void>(() => {}));
      const heard = mount();
      await vi.advanceTimersByTimeAsync(100);
      const close = await heard;
      await act(async () => {
        void close();
        await vi.advanceTimersByTimeAsync(1_000);
        void close();
        await vi.advanceTimersByTimeAsync(6_000);
      });
      expect(destroyMock).not.toHaveBeenCalled();
      expect(wb.closeUnsaved.asking).toBe(true);
    } finally {
      vi.mocked(flushIndexStore).mockImplementation(async () => undefined);
      vi.useRealTimers();
    }
  });

  it("asks when a save is still running, and closes by itself once it has landed (53.0)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let land!: () => void;
      const { flushIndexStore } = await import("../lib/index-store");
      vi.mocked(flushIndexStore).mockImplementationOnce(() => new Promise<void>((r) => (land = r)));
      const heard = mount();
      await vi.advanceTimersByTimeAsync(100);
      const close = await heard;
      const closing = act(async () => { await close(); });
      await vi.advanceTimersByTimeAsync(3_100);
      await closing;
      expect(destroyMock).not.toHaveBeenCalled();
      expect(wb.closeUnsaved.asking).toBe(true);
      await act(async () => land());
      expect(destroyMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays open when the reader chose to, though the save lands later (53.0)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let land!: () => void;
      const { flushIndexStore } = await import("../lib/index-store");
      vi.mocked(flushIndexStore).mockImplementationOnce(() => new Promise<void>((r) => (land = r)));
      const heard = mount();
      await vi.advanceTimersByTimeAsync(100);
      const close = await heard;
      const closing = act(async () => { await close(); });
      await vi.advanceTimersByTimeAsync(3_100);
      await closing;
      act(() => wb.closeUnsaved.stay());
      await act(async () => land());
      expect(destroyMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the app at once that it has heard, before it saves", async () => {
    const { invokeCmd } = await import("../lib/invoke-cmd");
    const close = await mount();
    vi.mocked(invokeCmd).mockClear();
    const closing = act(close);
    expect(invokeCmd).toHaveBeenCalledWith("close_heard_cmd");
    await closing;
  });
});

describe("saving the conversation while an answer is written (53.0)", () => {
  let wb!: Workbench;
  const turn = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text", text }] }) as PageWiseUIMessage;
  const Q = turn("u1", "user", "a question");
  const show = (...list: PageWiseUIMessage[]) => act(async () => wb.assistant.agent.messages.set(list));
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  beforeEach(async () => {
    vi.clearAllMocks();
    unsaved = [];
    loadDocumentMock.mockResolvedValue(makeDoc("/a.pdf", "a.pdf"));
    loadChatMock.mockResolvedValue([]);
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => {
      wb.library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    vi.useFakeTimers();
    saveChatMock.mockClear();
  });
  afterEach(() => {
    agentState.replacing = agentState.busy = false;
    vi.useRealTimers();
  });

  it("saves the question at once, and the answer every few seconds, not only when it ends", async () => {
    await show(Q);
    await pass(1);
    expect(saveChatMock).toHaveBeenCalledTimes(1);
    for (let i = 1; i <= 120; i++) {
      await show(Q, turn("a1", "assistant", "word ".repeat(i)));
      await pass(100);
    }
    // 12 s of a change every 100 ms: at 5 s and at 10 s.
    expect(saveChatMock).toHaveBeenCalledTimes(3);
    await pass(600);
    expect(saveChatMock).toHaveBeenCalledTimes(4);
    await pass(10_000);
    expect(saveChatMock).toHaveBeenCalledTimes(4);
  });

  it("does not save a transcript whose old answer is out while the question is asked again", async () => {
    agentState.replacing = agentState.busy = true;
    await show(Q);
    await pass(6_000);
    await show(Q, turn("a2", "assistant", "the whole new answer"));
    await pass(6_000);
    expect(saveChatMock).not.toHaveBeenCalled();
    // It ends without another change to the transcript.
    agentState.replacing = agentState.busy = false;
    act(() => wb.document.setPage(2));
    await pass(600);
    expect(saveChatMock).toHaveBeenCalledTimes(1);
  });
});

describe("useWorkbench panel on first launch (v31.1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  async function open(history: PageWiseUIMessage[]) {
    loadDocumentMock.mockResolvedValue(makeDoc("/a.pdf", "a.pdf"));
    loadChatMock.mockImplementation(async () => history);
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    const view = render(<Probe />);
    await act(async () => {
      wb.library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    return { wb: () => wb, view };
  }
  const history: PageWiseUIMessage[] = [{ id: "u1", role: "user", parts: [{ type: "text", text: "q" }] }];

  it("starts closed for a document with no saved conversation, and records no choice", async () => {
    const { wb } = await open([]);
    expect(wb().assistant.open).toBe(false);
    expect(localStorage.getItem("pagewise.agentOpen")).toBeNull();
  });

  it("starts open for a document with a saved conversation", async () => {
    const { wb } = await open(history);
    await waitFor(() => expect(wb().assistant.open).toBe(true));
  });

  it("keeps the reader's own choice once they make one", async () => {
    const first = await open(history);
    act(() => first.wb().assistant.setOpen(false));
    expect(localStorage.getItem("pagewise.agentOpen")).toBe("0");
    first.view.unmount();
    const { wb } = await open(history);
    expect(wb().assistant.open).toBe(false);
  });

  it("opens for now, without overriding the Living Margin default next time (P1)", async () => {
    const first = await open([]);
    act(() => first.wb().assistant.setOpen(true, false));
    expect(first.wb().assistant.open).toBe(true);
    expect(localStorage.getItem("pagewise.agentOpen")).toBeNull();
    first.view.unmount();
    const { wb } = await open([]);
    expect(wb().assistant.open).toBe(false);
  });
});

describe("a conversation that could not be read (v31.2)", () => {
  it("is not overwritten with an empty one when the reader moves on", async () => {
    loadDocumentMock.mockImplementation(async (path: string) => makeDoc(path, path.slice(1)));
    // The sidecar read failed once (a lock, a hiccup): the chat shows as empty.
    loadChatMock.mockImplementation(async () => []);
    saveChatMock.mockClear();
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.doc?.path).toBe("/a.pdf"));
    await act(async () => wb.library.openPath("/b.pdf"));
    await waitFor(() => expect(wb.document.doc?.path).toBe("/b.pdf"));
    expect(saveChatMock.mock.calls.filter(([path, messages]) => path === "/a.pdf" && (messages as unknown[]).length === 0)).toEqual([]);
  });
});

describe("unlocking another document (v31.2)", () => {
  it("opens it at its own page, not the page the previous one was on", async () => {
    vi.clearAllMocks();
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock
      .mockResolvedValueOnce({ ...makeDoc("/a.pdf", "a.pdf"), totalPages: 60 })
      .mockRejectedValueOnce(new Error("pdf-encrypted: PDF requires a password"))
      .mockResolvedValueOnce({ ...makeDoc("/b.pdf", "b.pdf"), totalPages: 60 });
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    act(() => wb.document.setPage(37));
    await act(async () => wb.library.openPath("/b.pdf"));
    await waitFor(() => expect(wb.document.passwordPrompt.path).toBe("/b.pdf"));
    await act(async () => wb.document.passwordPrompt.unlock("secret"));
    await waitFor(() => expect(wb.document.doc?.path).toBe("/b.pdf"));
    const opts = loadDocumentMock.mock.calls[loadDocumentMock.mock.calls.length - 1]![3] as { initialPage: (identity: string) => Promise<number> };
    expect(await opts.initialPage("id-b")).toBe(1);
  });
});

describe("the file-changed toast (v31.2)", () => {
  it("reloads only the document it was about, not one opened since", async () => {
    cleanup(); // earlier tests' workbenches would hear the same focus event
    vi.clearAllMocks();
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockImplementation(async (path: string) => makeDoc(path, path.slice(1)));
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    // A changes on disk while an answer streams: the reload waits behind a toast.
    agentState.busy = true;
    diskStamp.value = "stamp-a-2";
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(showToastMock.mock.calls.some((c) => c[0] === "toast.fileChangedOnDisk")).toBe(true));
    const reload = showToastMock.mock.calls.find((c) => c[0] === "toast.fileChangedOnDisk")![2] as { onClick: () => void };
    agentState.busy = false;
    await act(async () => wb.library.openPath("/b.pdf"));
    await waitFor(() => expect(wb.document.doc?.path).toBe("/b.pdf"));
    const opens = loadDocumentMock.mock.calls.length;
    await act(async () => reload.onClick());
    expect(loadDocumentMock.mock.calls.map((c) => c[0])).toEqual(loadDocumentMock.mock.calls.slice(0, opens).map((c) => c[0]));
    expect(wb.document.doc?.path).toBe("/b.pdf");
  });
});

describe("a file saved again while an answer is written, and then renamed (61.0)", () => {
  it("has the answer saved under its new content, though it is never read again", async () => {
    cleanup();
    vi.clearAllMocks();
    diskStamp.value = "";
    const docA = makeDoc("/a.pdf", "a.pdf");
    loadChatMock.mockResolvedValue([]);
    loadDocumentMock.mockReset().mockResolvedValueOnce(docA).mockRejectedValue(new Error("the file is gone"));
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    agentState.busy = true;
    Object.assign(diskStamp, { value: "stamp-a-2", identity: "fnv1a64:0000000000000002:100" });
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(showToastMock.mock.calls.some((c) => c[0] === "toast.fileChangedOnDisk")).toBe(true));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    // Renamed: nothing can be read at this name any more.
    diskStamp.identity = "";
    agentState.busy = false;
    const answer = { id: "a1", role: "assistant", parts: [{ type: "text", text: "the answer" }] } as PageWiseUIMessage;
    await act(async () => wb.assistant.agent.messages.set([answer]));
    await waitFor(() => expect(saveChatMock).toHaveBeenCalled(), { timeout: 3_000 });
    expect(saveChatMock.mock.calls.map(([, , identity]) => identity)).toEqual(saveChatMock.mock.calls.map(() => "fnv1a64:0000000000000002:100"));
    diskStamp.value = "";
  });
});

describe("a document whose record may be another's (61.0)", () => {
  const turn = (id: string, role: "user" | "assistant" = "user") => ({ id, role, parts: [{ type: "text", text: id }] }) as PageWiseUIMessage;
  const found = { kind: "replaced", from: "parked", name: "a.pdf", marks: 2, findings: 0, questions: 1 };
  const ids = (wb: Workbench) => wb.assistant.agent.messages.list.map((m) => m.id);
  let wb!: Workbench;
  async function openA() {
    cleanup();
    vi.clearAllMocks();
    diskStamp.value = "";
    loadDocumentMock.mockReset().mockImplementation(async (path: string) => ({ ...makeDoc(path, "a.pdf"), stamp: diskStamp.value || "stamp-a.pdf" }));
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
  }
  afterEach(() => Object.assign(record, { another: false, found: null }));

  it("has nothing of the conversation of the one before when the file is replaced while it is open", async () => {
    loadChatMock.mockResolvedValue([turn("q1"), turn("a1", "assistant")]);
    await openA();
    await waitFor(() => expect(ids(wb)).toEqual(["q1", "a1"]));
    loadChatMock.mockResolvedValue([]);
    Object.assign(record, { another: true, found });
    diskStamp.value = "stamp-a2";
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(wb.document.doc?.stamp).toBe("stamp-a2"));
    await waitFor(() => expect(wb.record.found).toEqual(found));
    expect(ids(wb)).toEqual([]);
    const saves = saveChatMock.mock.calls.length;
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 700))));
    expect(saveChatMock.mock.calls.length).toBe(saves);
    diskStamp.value = "";
  });

  it("is given it, or not, when the reader says so", async () => {
    loadChatMock.mockResolvedValue([]);
    record.found = { ...found, kind: "lost" };
    await openA();
    await waitFor(() => expect(wb.record.found?.kind).toBe("lost"));
    record.take.mockResolvedValueOnce(false);
    await act(async () => expect(await wb.record.take()).toBe(false));
    expect(wb.record.found).not.toBeNull();
    agentState.busy = true;
    await act(async () => expect(await wb.record.take()).toBe(false));
    agentState.busy = false;
    loadChatMock.mockResolvedValue([turn("q1")]);
    await act(async () => expect(await wb.record.take()).toBe(true));
    await waitFor(() => expect(ids(wb)).toEqual(["q1"]));
    expect(wb.record.found).toBeNull();
    await openA();
    await waitFor(() => expect(wb.record.found).not.toBeNull());
    await act(async () => wb.record.decline());
    expect(record.decline).toHaveBeenCalledOnce();
    expect(wb.record.found).toBeNull();
  });

  it("begins with nothing when what it opened with is another's, after that is saved as the other's (62.0)", async () => {
    loadChatMock.mockResolvedValue([turn("q1"), turn("a1", "assistant")]);
    record.found = { ...found, kind: "changed", from: "/a.pdf" };
    await openA();
    await waitFor(() => expect(wb.record.found?.kind).toBe("changed"));
    await waitFor(() => expect(ids(wb)).toEqual(["q1", "a1"]));
    saveChatMock.mockClear();
    let savedFirst = 0;
    record.decline.mockImplementationOnce(async () => void (savedFirst = saveChatMock.mock.calls.length));
    await act(async () => wb.record.decline());
    expect(savedFirst).toBe(1);
    expect((saveChatMock.mock.calls[0]![1] as { id: string }[]).map((m) => m.id)).toEqual(["q1", "a1"]);
    expect(wb.record.found).toBeNull();
    await waitFor(() => expect(ids(wb)).toEqual([]));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 700))));
    expect(saveChatMock).toHaveBeenCalledTimes(1);
  });
});

describe("switching to a long document (45.0, S2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  type Opts = { onFastShell?: (doc: LoadedDocument) => void };

  function setup() {
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    return () => wb;
  }

  it("shows B's first frame while B's text is still being read, with A open", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const docB = makeDoc("/b.pdf", "b.pdf");
    let finishB: ((d: LoadedDocument) => void) | null = null;
    loadDocumentMock.mockImplementation((path: string, _p: unknown, _s: unknown, opts?: Opts) => {
      if (path === "/a.pdf") return Promise.resolve(docA);
      opts?.onFastShell?.({ ...docB, extracting: true } as LoadedDocument);
      return new Promise<LoadedDocument>((resolve) => {
        finishB = resolve;
      });
    });
    loadChatMock.mockResolvedValue([]);
    const wb = setup();
    await act(async () => {
      wb().library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb().document.doc?.path).toBe("/a.pdf"));

    act(() => {
      wb().library.openPath("/b.pdf");
    });
    // B is on screen before its load resolves: the fast shell, not A held until B is read.
    await waitFor(() => {
      expect(wb().document.doc?.path).toBe("/b.pdf");
      expect(wb().document.phase).toBe("ready");
    });
    // The reader moves on in B before its text is in; that page stands when it arrives.
    act(() => wb().document.setPage(3));
    await act(async () => {
      finishB!(docB);
    });
    await waitFor(() => expect(wb().document.chatLoading).toBe(false));
    expect(wb().document.doc?.path).toBe("/b.pdf");
    expect(wb().document.page).toBe(3);
  });

  it("opens B at its own page when its text arrives right behind its shell, not at A's", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const docB = makeDoc("/b.pdf", "b.pdf");
    loadDocumentMock.mockImplementation((path: string, _p: unknown, _s: unknown, opts?: Opts) => {
      if (path === "/a.pdf") return Promise.resolve(docA);
      opts?.onFastShell?.({ ...docB, extracting: true } as LoadedDocument);
      return Promise.resolve(docB);
    });
    loadChatMock.mockResolvedValue([]);
    const wb = setup();
    await act(async () => {
      wb().library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb().document.doc?.path).toBe("/a.pdf"));
    act(() => wb().document.setPage(3));
    await act(async () => {
      wb().library.openPath("/b.pdf");
    });
    await waitFor(() => {
      expect(wb().document.doc?.path).toBe("/b.pdf");
      expect(wb().document.chatLoading).toBe(false);
    });
    expect(wb().document.page).toBe(1);
  });

  it("reopens A, after saving its conversation, when B fails after its shell went up", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const docB = makeDoc("/b.pdf", "b.pdf");
    const historyA: PageWiseUIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Q" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "A" }] },
    ];
    let failB: ((e: Error) => void) | null = null;
    loadDocumentMock.mockImplementation((path: string, _p: unknown, _s: unknown, opts?: Opts) => {
      if (path === "/a.pdf") return Promise.resolve(docA);
      opts?.onFastShell?.({ ...docB, extracting: true } as LoadedDocument);
      return new Promise<LoadedDocument>((_resolve, reject) => {
        failB = reject;
      });
    });
    loadChatMock.mockImplementation(async (path: string) => (path === "/a.pdf" ? historyA : []));
    const wb = setup();
    await act(async () => {
      wb().library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb().assistant.agent.messages.list).toHaveLength(2));

    act(() => {
      wb().library.openPath("/b.pdf");
    });
    await waitFor(() => expect(wb().document.doc?.path).toBe("/b.pdf"));
    await act(async () => {
      failB!(new Error("pdf-damaged"));
    });

    await waitFor(() => {
      expect(wb().document.doc?.path).toBe("/a.pdf");
      expect(wb().document.phase).toBe("ready");
      expect(wb().assistant.agent.messages.list.map((m) => m.id)).toEqual(["u1", "a1"]);
    });
    // A came back through an ordinary open, after its conversation was written.
    expect(loadDocumentMock.mock.calls.map((c) => c[0])).toEqual(["/a.pdf", "/b.pdf", "/a.pdf"]);
    expect(saveChatMock).toHaveBeenCalledWith("/a.pdf", expect.any(Array), expect.anything());
    // B's error stays up: it is why the reader is back on A.
    expect(wb().document.fileError.message).toBeTruthy();
  });

  it("keeps an unlocked A on screen, not B's shell, so a failed B never asks for A's password", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const docB = makeDoc("/b.pdf", "b.pdf");
    let failB: ((e: Error) => void) | null = null;
    let aOpens = 0;
    loadDocumentMock.mockImplementation((path: string, _p: unknown, _s: unknown, opts?: Opts) => {
      if (path === "/a.pdf") {
        aOpens += 1;
        return aOpens === 1 ? Promise.reject(new Error("pdf-encrypted: PDF requires a password")) : Promise.resolve(docA);
      }
      opts?.onFastShell?.({ ...docB, extracting: true } as LoadedDocument);
      return new Promise<LoadedDocument>((_resolve, reject) => {
        failB = reject;
      });
    });
    loadChatMock.mockResolvedValue([]);
    const wb = setup();
    await act(async () => {
      wb().library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb().document.passwordPrompt.path).toBe("/a.pdf"));
    await act(async () => {
      await wb().document.passwordPrompt.unlock("secret");
    });
    await waitFor(() => expect(wb().document.doc?.path).toBe("/a.pdf"));

    act(() => {
      wb().library.openPath("/b.pdf");
    });
    await waitFor(() => expect(failB).not.toBeNull());
    // B's shell did not go up over the unlocked A.
    expect(wb().document.doc?.path).toBe("/a.pdf");
    await act(async () => {
      failB!(new Error("pdf-damaged"));
    });
    await waitFor(() => expect(wb().document.phase).toBe("ready"));
    expect(wb().document.doc?.path).toBe("/a.pdf");
    expect(wb().document.passwordPrompt.path).toBeFalsy();
    // A was put back as it was, not opened again.
    expect(aOpens).toBe(2);
  });

  it("reopens A with its conversation as it was in memory when saving it failed", async () => {
    const docA = makeDoc("/a.pdf", "a.pdf");
    const docB = makeDoc("/b.pdf", "b.pdf");
    const historyA: PageWiseUIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Q" }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "A" }] },
    ];
    let failB: ((e: Error) => void) | null = null;
    loadDocumentMock.mockImplementation((path: string, _p: unknown, _s: unknown, opts?: Opts) => {
      if (path === "/a.pdf") return Promise.resolve(docA);
      opts?.onFastShell?.({ ...docB, extracting: true } as LoadedDocument);
      return new Promise<LoadedDocument>((_resolve, reject) => {
        failB = reject;
      });
    });
    // The disk has only what was there before: the save on the way to B fails.
    let aReads = 0;
    loadChatMock.mockImplementation(async (path: string) => (path === "/a.pdf" && aReads++ === 0 ? historyA : []));
    saveChatMock.mockRejectedValueOnce(new Error("disk full"));
    const wb = setup();
    await act(async () => {
      wb().library.openPath("/a.pdf");
    });
    await waitFor(() => expect(wb().assistant.agent.messages.list).toHaveLength(2));

    act(() => {
      wb().library.openPath("/b.pdf");
    });
    await waitFor(() => expect(wb().document.doc?.path).toBe("/b.pdf"));
    await act(async () => {
      failB!(new Error("pdf-damaged"));
    });

    await waitFor(() => {
      expect(wb().document.doc?.path).toBe("/a.pdf");
      expect(wb().document.phase).toBe("ready");
    });
    expect(wb().assistant.agent.messages.list.map((m) => m.id)).toEqual(["u1", "a1"]);
  });
});

describe("opening a document (53.0)", () => {
  it("says where the reader is back at, and nothing the header already shows", async () => {
    vi.clearAllMocks();
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockResolvedValueOnce(makeDoc("/plain.pdf", "plain.pdf"));
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/plain.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    expect(showToastMock).not.toHaveBeenCalled();
  });

  it("opens at the line it was left at, and saves the reader's place on the page (54.0)", async () => {
    vi.clearAllMocks();
    const { addRecentFile, getRecentFiles, reconcileRecentFiles, updateRecentProgress } = await import("../lib/recent-files");
    const left = [{ path: "/long.pdf", name: "long.pdf", kind: "pdf" as const, openedAt: 1, lastPage: 7, lastTop: 0.62 }];
    vi.mocked(getRecentFiles).mockResolvedValueOnce(left);
    vi.mocked(reconcileRecentFiles).mockResolvedValue(left);
    vi.mocked(addRecentFile).mockResolvedValue(left);
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockResolvedValueOnce({ ...makeDoc("/long.pdf", "long.pdf"), totalPages: 20 });
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await waitFor(() => expect(wb.library.recentFiles).toHaveLength(1));
    await act(async () => wb.library.openPath("/long.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    expect(wb.document.page).toBe(7);
    expect(wb.document.resume).toEqual({ page: 7, topFraction: 0.62 });
    await act(async () => wb.document.readTo({ page: 9, topFraction: 0.123456 }));
    await waitFor(() => expect(updateRecentProgress).toHaveBeenCalledWith("/long.pdf", expect.objectContaining({ lastPage: 9, lastTop: 0.1235 })));
  });

  it("opens where it was left under another name, though the row of this one says nothing of it (59.0)", async () => {
    vi.clearAllMocks();
    const { addRecentFile, getRecentFiles, placeOf, reconcileRecentFiles } = await import("../lib/recent-files");
    const row = [{ path: "/a.pdf", name: "a.pdf", kind: "pdf" as const, openedAt: 1, findingCount: 2 }];
    vi.mocked(getRecentFiles).mockResolvedValueOnce(row);
    vi.mocked(reconcileRecentFiles).mockResolvedValue(row);
    vi.mocked(addRecentFile).mockResolvedValue(row);
    vi.mocked(placeOf).mockResolvedValueOnce({ lastPage: 15, lastTop: 0.3 });
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockImplementationOnce(async (...args: unknown[]) => {
      const { initialPage } = args[3] as { initialPage: number | ((identity: string) => Promise<number>) };
      if (typeof initialPage === "function") await initialPage("id a");
      return { ...makeDoc("/a.pdf", "a.pdf"), totalPages: 20 };
    });
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await waitFor(() => expect(wb.library.recentFiles).toHaveLength(1));
    await act(async () => wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    expect(wb.document.resume).toEqual({ page: 15, topFraction: 0.3 });
  });

  it("keeps the line the reader is on when the window is closed, or another document opened, before the scroll settles (55.0)", async () => {
    vi.clearAllMocks();
    unsaved = [];
    const { updateRecentProgress } = await import("../lib/recent-files");
    const { answerReadingPlace } = await import("../lib/reading-place");
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockImplementation(async (path: string) => ({ ...makeDoc(path, path.slice(1)), totalPages: 20 }));
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => wb.library.openPath("/long.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    let place = { page: 9, topFraction: 0.5 };
    const stop = answerReadingPlace(() => place);
    vi.mocked(updateRecentProgress).mockClear();
    await act(async () => wb.library.openPath("/other.pdf"));
    expect(updateRecentProgress).toHaveBeenCalledWith("/long.pdf", expect.objectContaining({ lastPage: 9, lastTop: 0.5 }));
    await waitFor(() => expect(wb.document.doc?.path).toBe("/other.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    place = { page: 12, topFraction: 0.25 };
    let written = false;
    vi.mocked(updateRecentProgress).mockImplementation(async (path, progress) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      if (path === "/other.pdf" && progress.lastPage === 12 && progress.lastTop === 0.25) written = true;
      return [];
    });
    destroyMock.mockImplementationOnce(async () => void expect(written).toBe(true));
    await act(() => closeHandler!({ preventDefault: () => {} }));
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(written).toBe(true);
    vi.mocked(updateRecentProgress).mockImplementation(async () => []);
    stop();
  });

  it("opens the document the app was started with where it was left, the list of them being read or not (54.0)", async () => {
    vi.clearAllMocks();
    const { addRecentFile, getRecentFiles, reconcileRecentFiles } = await import("../lib/recent-files");
    const left = [{ path: "/long.pdf", name: "long.pdf", kind: "pdf" as const, openedAt: 1, lastPage: 7, lastTop: 0.62 }];
    let read!: () => void;
    vi.mocked(getRecentFiles).mockReturnValueOnce(new Promise((resolve) => (read = () => resolve(left))));
    vi.mocked(reconcileRecentFiles).mockResolvedValue(left);
    vi.mocked(addRecentFile).mockResolvedValue(left);
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockResolvedValueOnce({ ...makeDoc("/long.pdf", "long.pdf"), totalPages: 20 });
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => {
      const opening = wb.library.openPath("/long.pdf");
      await new Promise((r) => setTimeout(r, 20));
      read();
      await opening;
    });
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    expect(wb.document.page).toBe(7);
    expect(wb.document.resume).toEqual({ page: 7, topFraction: 0.62 });
  });
});

describe("leaving a document (60.0)", () => {
  it("lets go of its conversation: the export reads the messages when asked, and is not renewed with them", async () => {
    cleanup();
    vi.clearAllMocks();
    loadChatMock.mockImplementation(async () => []);
    loadDocumentMock.mockResolvedValueOnce(makeDoc("/a.pdf", "a.pdf"));
    let wb!: Workbench;
    function Probe() {
      wb = useWorkbench();
      return <>{wb.agentHost}</>;
    }
    render(<Probe />);
    await act(async () => void wb.library.openPath("/a.pdf"));
    await waitFor(() => expect(wb.document.phase).toBe("ready"));
    const exportChat = wb.assistant.exports.chat;
    await act(() => exportChat());
    expect(showToastMock).toHaveBeenCalledWith("toast.noMessages", "error");
    showToastMock.mockClear();
    act(() => wb.assistant.agent.messages.set([{ id: "u1", role: "user", parts: [{ type: "text", text: "Asked" }] }]));
    expect(wb.assistant.exports.chat).toBe(exportChat);
    await act(() => exportChat());
    expect(showToastMock).not.toHaveBeenCalledWith("toast.noMessages", "error");
  });
});
