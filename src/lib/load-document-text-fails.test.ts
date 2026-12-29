import { beforeEach, describe, expect, it, vi } from "vitest";

/** A page on the screen is not taken away because the file's text could not be read (57.0). */

let fail: ((e: Error) => void) | null = null;
const disposed = vi.fn();
let firstSize: { page: number; numPages: number; size: { width: number; height: number } } | null;
vi.mock("./pdf", () => ({
  documentKind: async () => "pdf",
  openDocument: () => new Promise((_, reject) => (fail = reject)),
  preparePdfSwitch: () => {},
  pinPdfSnapshot: () => {},
  disposeDocumentResources: (p: string) => disposed(p),
  getPdfOutline: async () => [{ title: "Chapter One", page: 2, level: 1 }],
  getPdfPageLabels: async () => null,
  getPdfAnnotations: async () => [],
  getInitialPageSize: async () => firstSize,
}));
vi.mock("./allowed-paths", () => ({ requireGrantedPath: async () => {} }));
vi.mock("./file-stamp", () => ({ fileStamp: async () => "s1" }));
vi.mock("./index-store", () => ({ loadIndexedPages: async () => [] }));
vi.mock("../document/index-queue", () => ({ scheduleIndex: () => {} }));

const { loadDocument } = await import("./load-document");

async function openThenFail(error: string, signal?: AbortSignal) {
  const onFastShell = vi.fn();
  const opened = loadDocument("/docs/sheet.pdf", undefined, signal, { deferCache: true, onFastShell });
  opened.catch(() => {});
  if (firstSize) await vi.waitFor(() => expect(onFastShell).toHaveBeenCalled());
  else await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
  fail!(new Error(error));
  return opened;
}

beforeEach(() => {
  disposed.mockClear();
  fail = null;
  firstSize = { page: 1, numPages: 3, size: { width: 612, height: 792 } };
});

describe("a document whose text cannot be read, with its page on the screen", () => {
  it.each(["open-timeout: 180000 ms", "PDF read failed: bad xref", "pdf-damaged: no pages"])("stays open: %s", async (error) => {
    const doc = await openThenFail(error);
    // No text on any page, and not still being read: recognised from the picture, as a scan is.
    expect(doc.pages.map((p) => p.text)).toEqual(["", "", ""]);
    expect(doc.extracting).toBeUndefined();
    expect(doc.outline?.map((h) => h.title)).toEqual(["Chapter One"]);
    expect(disposed).not.toHaveBeenCalled();
  });

  it.each(["pdf-encrypted: password", "file-missing: gone", "file-too-large: 9 bytes; max 1"])("is refused as before: %s", async (error) => {
    await expect(openThenFail(error)).rejects.toThrow(error);
    expect(disposed).toHaveBeenCalled();
  });

  it("is refused as before when nothing of it was shown", async () => {
    firstSize = null;
    await expect(openThenFail("pdf-damaged: no pages")).rejects.toThrow("pdf-damaged");
  });

  it("is given up when the reader has gone to another", async () => {
    const gone = new AbortController();
    const opened = openThenFail("open-timeout: 180000 ms", gone.signal);
    await new Promise((r) => setTimeout(r, 0));
    gone.abort();
    await expect(opened).rejects.toThrow();
  });
});
