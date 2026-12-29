// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const getDocumentMock = vi.fn();
vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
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
  invoke: async (cmd: string) =>
    cmd === "read_file_bytes" ? new Uint8Array([0x25, 0x50, 0x44, 0x46]) : null,
  convertFileSrc: (p: string) => `asset://${p}`,
  Channel: class {
    readonly onmessage: (m: unknown) => void;
    constructor(onmessage: (m: unknown) => void = () => {}) {
      this.onmessage = onmessage;
    }
  },
}));

import { getPdfOutline, getPdfDocument, setActivePdfPath } from "./pdf";
import { findSectionIndex, sectionRange } from "./section-range";
import { outlineTree, usableOutline } from "./outline-nav";

const ref = (page: number) => [{ num: page, gen: 0 }, { name: "XYZ" }];

/** A 600-page textbook: 12 chapters of 50 pages, 15 bookmarked sections each (192 bookmarks). */
function textbook() {
  return Array.from({ length: 12 }, (_, c) => ({
    title: `Chapter ${c + 1}`,
    dest: ref(c * 50 + 1),
    items: Array.from({ length: 15 }, (_, s) => ({
      title: `${c + 1}.${s + 1} Section`,
      dest: ref(c * 50 + 1 + s * 3),
      items: [],
    })),
  }));
}

async function outlineOf(path: string, tree: unknown[], maxEntries?: number) {
  getDocumentMock.mockImplementation(() => ({
    promise: Promise.resolve({
      numPages: 600,
      loadingTask: { destroy: () => {} },
      getOutline: async () => tree,
      getPageIndex: async (r: { num: number }) => r.num - 1,
      getPageLabels: async () => null,
      getPage: async () => ({ getAnnotations: async () => [], cleanup: () => {} }),
    }),
  }));
  setActivePdfPath(path);
  await getPdfDocument(path);
  const raw = await getPdfOutline(path, maxEntries);
  return usableOutline(
    raw.filter((b): b is { title: string; page: number; level: number } => b.page !== null),
    600,
  );
}

describe("authored bookmarks on a book with more than 100 entries", () => {
  it("keeps every chapter and section of a 192-bookmark book", async () => {
    // Until this fix the tree was cut at 100 entries depth-first: chapters 8-12
    // were gone and "7.3 Section" (the last kept) ran from page 307 to 600.
    const outline = await outlineOf("/docs/book.pdf", textbook());
    expect(outline).toHaveLength(192);
    expect(outline.map((h) => h.title)).toContain("Chapter 12");
    const last = sectionRange(outline, findSectionIndex(outline, "7.3 Section"), 600);
    expect(last?.endPage).toBe(310);
  });

  it("puts each section under its chapter (57.0)", async () => {
    const outline = await outlineOf("/docs/book-levels.pdf", textbook());
    expect(outline.slice(0, 2).map((h) => h.level)).toEqual([1, 2]);
    const tree = outlineTree(outline);
    expect(tree.hasChildren[0]).toBe(true);
    expect(tree.parent.slice(0, 3)).toEqual([-1, 0, 0]);
    expect(outline[tree.parent[17]!]!.title).toBe("Chapter 2");
  });

  it("drops whole deeper levels, not later chapters, when the tree is over the bound", async () => {
    const outline = await outlineOf("/docs/book-capped.pdf", textbook(), 100);
    expect(outline.map((h) => h.title)).toEqual(
      Array.from({ length: 12 }, (_, c) => `Chapter ${c + 1}`),
    );
    // Every kept heading still has its true successor: chapter 7 ends at chapter 8.
    const ch7 = sectionRange(outline, findSectionIndex(outline, "Chapter 7"), 600);
    expect(ch7).toEqual({ title: "Chapter 7", startPage: 301, endPage: 351 });
  });

  it("gives up on bookmarks whose top level alone is over the bound", async () => {
    // A cut top level has no correct end for its last entry; the structure or
    // synthesized outline is used instead.
    const flat = Array.from({ length: 20 }, (_, i) => ({ title: `B${i}`, dest: ref(i + 1), items: [] }));
    expect(await outlineOf("/docs/flat.pdf", flat, 10)).toEqual([]);
  });
});
