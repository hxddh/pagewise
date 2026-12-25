// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const getDocumentMock = vi.fn();
const invokeMock = vi.fn();

vi.mock("./runtime", () => ({
  isTauriRuntime: () => true,
}));

vi.mock("./pdf-loader", () => ({
  getSharedPdfWorker: () => undefined,
  getPdfJs: async () => ({
    getDocument: getDocumentMock,
    TextLayer: class {
      render() {
        return Promise.resolve();
      }
      cancel() {}
    },
  }),
  pdfCMapUrl: () => "/cmaps/",
  pdfStandardFontUrl: () => "/fonts/",
  pdfWasmUrl: () => "/wasm/",
  pdfIccUrl: () => "/iccs/",
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
  Channel: class {
    readonly onmessage: (m: unknown) => void;
    constructor(onmessage: (m: unknown) => void = () => {}) {
      this.onmessage = onmessage;
    }
  },
}));

import {
  __resetPdfForTests,
  clearPdfCache,
  disposeDocumentResources,
  getPdfAnnotations,
  getPdfOutline,
  getPdfPageLabels,
  getPdfDocument,
  pinPdfSnapshot,
  preparePdfSwitch,
  setActivePdfPath,
} from "./pdf";

function fakeDoc(opts: {
  title: string;
  labels: string[];
  note: string;
  destroySpy: () => void;
}) {
  return {
    numPages: opts.labels.length,
    loadingTask: { destroy: opts.destroySpy },
    getOutline: async () => [{ title: opts.title, dest: [{ num: 1, gen: 0 }, { name: "XYZ" }], items: [] }],
    getPageIndex: async () => 0,
    getPageLabels: async () => opts.labels,
    getPage: async (p: number) => ({
      getAnnotations: async () =>
        p === 1
          ? [
              {
                id: "note-1",
                subtype: "Text",
                contentsObj: { str: opts.note, dir: "ltr" },
                titleObj: { str: "Reviewer", dir: "ltr" },
                rect: [10, 20, 40, 50],
              },
            ]
          : [],
      cleanup: () => {},
    }),
  };
}

describe("pdf document lifecycle across A → B switches (B-01)", () => {
  afterEach(() => {
    __resetPdfForTests();
    getDocumentMock.mockReset();
    invokeMock.mockReset();
  });

  it("preserves B's outline, pageLabels, and annotations with 1 parse when switching while A is active", async () => {
    const destroyA = vi.fn();
    const destroyB = vi.fn();

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "read_file_bytes") return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
      return null;
    });

    let callsForB = 0;
    getDocumentMock.mockImplementation(() => {
      const callIdx = getDocumentMock.mock.calls.length;
      if (callIdx === 1) {
        return {
          promise: Promise.resolve(
            fakeDoc({ title: "Doc A", labels: ["1", "2"], note: "Note A", destroySpy: destroyA }),
          ),
        };
      }
      callsForB += 1;
      return {
        promise: Promise.resolve(
          fakeDoc({
            title: "Doc B Chapter 1",
            labels: ["i", "ii", "1"],
            note: "Note B",
            destroySpy: destroyB,
          }),
        ),
      };
    });

    // 1. Open A and mark A active (PreviewPane mounted on A).
    setActivePdfPath("/docs/a.pdf");
    await getPdfDocument("/docs/a.pdf");

    // 2. Switch to B: loadDocument(B) stages B BEFORE scopeRef.dispose() tears down A!
    preparePdfSwitch("/docs/b.pdf");
    const [outlineB, labelsB, annotsB] = await Promise.all([
      getPdfOutline("/docs/b.pdf"),
      getPdfPageLabels("/docs/b.pdf", 3),
      getPdfAnnotations("/docs/b.pdf", 3),
    ]);

    expect(outlineB).toEqual([{ title: "Doc B Chapter 1", page: 1, level: 0 }]);
    expect(labelsB).toEqual(["i", "ii", "1"]);
    expect(annotsB).toHaveLength(1);
    expect(annotsB[0]!.contents).toBe("Note B");

    // 3. Dispose A's scope (`clearPdfCache()` with no args) and activate B.
    clearPdfCache();
    setActivePdfPath("/docs/b.pdf");
    await getPdfDocument("/docs/b.pdf");

    expect(destroyA).toHaveBeenCalledTimes(1);
    expect(destroyB).not.toHaveBeenCalled();
    expect(callsForB).toBe(1);
  });

  it("invokes close_document_cmd for A while preserving staged B on document-scope teardown", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "read_file_bytes") return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
      return null;
    });
    getDocumentMock.mockImplementation(() => ({
      promise: Promise.resolve(
        fakeDoc({ title: "Doc", labels: ["1"], note: "", destroySpy: () => {} }),
      ),
    }));

    setActivePdfPath("/docs/unlocked-a.pdf");
    await getPdfDocument("/docs/unlocked-a.pdf");

    // Stage B, then run scope teardown for A (`disposeDocumentResources(undefined, "/docs/unlocked-a.pdf")`).
    preparePdfSwitch("/docs/b.pdf");
    await getPdfDocument("/docs/b.pdf");
    disposeDocumentResources(undefined, "/docs/unlocked-a.pdf");

    const closeCalls = invokeMock.mock.calls.filter(([cmd]) => cmd === "close_document_cmd");
    expect(closeCalls).toEqual([["close_document_cmd", { path: "/docs/unlocked-a.pdf" }]]);
  });
});

describe("reading back what an export wrote, in a long document (52.0)", () => {
  afterEach(() => {
    __resetPdfForTests();
    getDocumentMock.mockReset();
    invokeMock.mockReset();
  });
  const long = (inside: boolean) => {
    invokeMock.mockImplementation(async (cmd: string) => (cmd === "has_evidence_cmd" ? inside : cmd === "read_file_bytes" ? new Uint8Array([0x25, 0x50, 0x44, 0x46]) : null));
    const getPage = vi.fn(async (page: number) => ({
      getAnnotations: async () => (page === 700 ? [{ subtype: "Highlight", id: "9R", titleObj: { str: "Reader · PageWise" }, contentsObj: { str: "from a colleague" }, rect: [1, 1, 9, 9] }] : []),
      cleanup: () => {},
    }));
    getDocumentMock.mockImplementation(() => ({ promise: Promise.resolve({ ...fakeDoc({ title: "Long", labels: [], note: "", destroySpy: () => {} }), numPages: 800, getPage }) }));
    return getPage;
  };

  it("looks at every page of one that carries it, past the limit for other people's notes", async () => {
    long(true);
    const notes = await getPdfAnnotations("/docs/long.pdf", 800);
    expect(notes.complete).toBe(true);
    expect(notes.map((n) => [n.page, n.contents, n.pagewise])).toEqual([[700, "from a colleague", true]]);
  });

  it("does not walk one that does not", async () => {
    const getPage = long(false);
    const notes = await getPdfAnnotations("/docs/long.pdf", 800);
    expect([notes.length, notes.complete]).toEqual([0, undefined]);
    expect(getPage).not.toHaveBeenCalled();
  });
});

describe("the snapshot pdf.js reads (v31 R-08, Codex on #181)", () => {
  afterEach(() => {
    __resetPdfForTests();
    getDocumentMock.mockReset();
    invokeMock.mockReset();
  });

  it("reads the pinned snapshot: the one being staged by a reload, not the one on screen", async () => {
    const { docCache } = await import("./doc-cache");
    docCache.set({ path: "/r.pdf", name: "r.pdf", kind: "pdf", pages: [], totalPages: 1, stamp: "old" });
    invokeMock.mockImplementation(async (cmd: string) => (cmd === "read_file_bytes" ? new Uint8Array([0x25, 0x50, 0x44, 0x46]) : null));
    getDocumentMock.mockImplementation(() => ({
      promise: Promise.resolve(fakeDoc({ title: "R", labels: ["1"], note: "n", destroySpy: () => {} })),
    }));
    pinPdfSnapshot("/r.pdf", "new");
    await getPdfDocument("/r.pdf");
    const read = invokeMock.mock.calls.find(([cmd]) => cmd === "read_file_bytes");
    expect((read![1] as { expectedStamp?: string }).expectedStamp).toBe("new");
    docCache.remove("/r.pdf");
    pinPdfSnapshot("/r.pdf", undefined);
  });
});

describe("a standalone image's frame (v31.1)", () => {
  it("is the image's own pixels, bottom-left origin, without asking pdf.js", async () => {
    const { docCache } = await import("./doc-cache");
    const { getPageGeometry } = await import("./pdf");
    docCache.set({ path: "/scan.png", name: "scan.png", kind: "image", pages: [], totalPages: 1, stamp: "s" });
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        naturalWidth = 300;
        naturalHeight = 200;
        decode() {
          return Promise.resolve();
        }
      },
    );
    getDocumentMock.mockClear();
    const g = await getPageGeometry("/scan.png", 1);
    expect([g.viewportWidth, g.viewportHeight]).toEqual([300, 200]);
    expect(g.toViewportPoint(10, 150)).toEqual([10, 50]);
    expect(g.toPdfPoint(10, 50)).toEqual([10, 150]);
    expect(getDocumentMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    docCache.remove("/scan.png");
  });
});
