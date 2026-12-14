// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A large PDF is read by range (46.0): pdf.js gets a range transport whose
 * reads go to `read_file_range`, and a range path that fails falls back to
 * reading the file whole rather than failing the document.
 */

const getDocumentMock = vi.fn();
const invokeMock = vi.fn();

class FakeRangeTransport {
  readonly ranges: Array<[number, Uint8Array | null]> = [];
  readonly length: number;
  readonly initialData: Uint8Array | null;
  constructor(length: number, initialData: Uint8Array | null) {
    this.length = length;
    this.initialData = initialData;
  }
  onDataRange(begin: number, chunk: Uint8Array | null) {
    this.ranges.push([begin, chunk]);
  }
  requestDataRange(_begin: number, _end: number) {}
}

vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("./pdf-loader", () => ({
  getSharedPdfWorker: () => undefined,
  getPdfJs: async () => ({ getDocument: getDocumentMock, PDFDataRangeTransport: FakeRangeTransport }),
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

import { __resetPdfForTests, getPdfDocument, RANGE_READ_MIN_BYTES } from "./pdf";

const fakeDoc = () => ({ numPages: 1, loadingTask: { destroy: vi.fn() } });

afterEach(() => {
  __resetPdfForTests();
  getDocumentMock.mockReset();
  invokeMock.mockReset();
});

describe("opening a large PDF", () => {
  it("hands pdf.js a range transport that reads through read_file_range", async () => {
    const doc = fakeDoc();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pdf_byte_length") return RANGE_READ_MIN_BYTES + 1;
      if (cmd === "read_file_range") return new Uint8Array([1, 2, 3]).buffer;
      throw new Error(`unexpected ${cmd}`);
    });
    let transport: FakeRangeTransport | undefined;
    getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport; data?: unknown; disableRange?: boolean }) => {
      transport = init.range;
      expect(init.data).toBeUndefined();
      expect(init.disableRange).toBe(false);
      return { promise: Promise.resolve(doc), destroy: vi.fn() };
    });

    await expect(getPdfDocument("/big.pdf")).resolves.toBe(doc);
    expect(transport?.length).toBe(RANGE_READ_MIN_BYTES + 1);
    transport!.requestDataRange(10, 13);
    await vi.waitFor(() => expect(transport!.ranges).toHaveLength(1));
    expect(transport!.ranges[0]![0]).toBe(10);
    expect([...transport!.ranges[0]![1]!]).toEqual([1, 2, 3]);
    expect(invokeMock).toHaveBeenCalledWith("read_file_range", expect.objectContaining({ path: "/big.pdf", start: 10, end: 13 }));
    expect(invokeMock).not.toHaveBeenCalledWith("read_file_bytes", expect.anything());
  });

  it("reads a small file whole", async () => {
    const doc = fakeDoc();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pdf_byte_length") return 1024;
      if (cmd === "read_file_bytes") return [37, 80, 68, 70];
      throw new Error(`unexpected ${cmd}`);
    });
    getDocumentMock.mockImplementation((init: { range?: unknown; data?: Uint8Array }) => {
      expect(init.range).toBeUndefined();
      expect(init.data).toBeInstanceOf(Uint8Array);
      return { promise: Promise.resolve(doc) };
    });
    await expect(getPdfDocument("/small.pdf")).resolves.toBe(doc);
  });

  it("falls back to the whole file when a range read fails", async () => {
    const doc = fakeDoc();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pdf_byte_length") return RANGE_READ_MIN_BYTES * 2;
      if (cmd === "read_file_range") throw new Error("range of 1 bytes is over the cap");
      if (cmd === "read_file_bytes") return [37, 80, 68, 70];
      throw new Error(`unexpected ${cmd}`);
    });
    getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport }) => {
      if (!init.range) return { promise: Promise.resolve(doc) };
      // pdf.js asks for the trailer; the read fails, the task is destroyed and its promise rejects.
      let reject: (e: unknown) => void = () => {};
      const promise = new Promise((_, r) => (reject = r));
      init.range.requestDataRange(0, 65536);
      return { promise, destroy: vi.fn(async () => reject(new Error("Worker was destroyed"))) };
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(getPdfDocument("/big.pdf")).resolves.toBe(doc);
    expect(invokeMock).toHaveBeenCalledWith("read_file_bytes", expect.anything());
    warn.mockRestore();
  });
});
