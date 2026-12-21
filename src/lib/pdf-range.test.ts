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
  abort() {}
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

import { __resetPdfForTests, clearPdfCache, getPdfDocument, RANGE_READ_MAX_BYTES, RANGE_READ_MIN_BYTES, RANGE_READ_TIMEOUT_MS } from "./pdf";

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
      // pdf.js asks for the trailer and the read fails. Destroying the task does NOT
      // settle its promise (as in the pdf.js this app ships, #242): the load must end anyway.
      const promise = new Promise(() => {});
      init.range.requestDataRange(0, 65536);
      return { promise, destroy: vi.fn(async () => {}) };
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(getPdfDocument("/big.pdf")).resolves.toBe(doc);
    expect(invokeMock).toHaveBeenCalledWith("read_file_bytes", expect.anything());
    warn.mockRestore();
  });
  it("reads a request over the per-call cap in pieces and hands it back whole", async () => {
    invokeMock.mockImplementation(async (cmd: string, args: { start: number; end: number }) => {
      if (cmd === "pdf_byte_length") return RANGE_READ_MAX_BYTES * 4;
      if (cmd === "read_file_range") {
        expect(args.end - args.start).toBeLessThanOrEqual(RANGE_READ_MAX_BYTES);
        return new Uint8Array(args.end - args.start).fill(args.start === 0 ? 1 : 2).buffer;
      }
      throw new Error(`unexpected ${cmd}`);
    });
    let transport: FakeRangeTransport | undefined;
    getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport }) => {
      transport = init.range;
      return { promise: Promise.resolve(fakeDoc()), destroy: vi.fn() };
    });
    await getPdfDocument("/huge-page.pdf");
    const end = RANGE_READ_MAX_BYTES + 10;
    transport!.requestDataRange(0, end);
    await vi.waitFor(() => expect(transport!.ranges).toHaveLength(1));
    const [begin, chunk] = transport!.ranges[0]!;
    expect(begin).toBe(0);
    expect(chunk!.length).toBe(end);
    expect([chunk![0], chunk![RANGE_READ_MAX_BYTES - 1], chunk![RANGE_READ_MAX_BYTES], chunk![end - 1]]).toEqual([1, 1, 2, 2]);
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "read_file_range")).toHaveLength(2);
  });

  it("drops a document whose range read fails after it opened, and reads it whole next time", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pdf_byte_length") return RANGE_READ_MIN_BYTES * 2;
      if (cmd === "read_file_range") throw new Error("the file changed");
      if (cmd === "read_file_bytes") return [37, 80, 68, 70];
      throw new Error(`unexpected ${cmd}`);
    });
    const whole = fakeDoc();
    let transport: FakeRangeTransport | undefined;
    const rangeTask = { promise: undefined as unknown, destroy: vi.fn(async () => {}) };
    const opened = { numPages: 2, loadingTask: rangeTask };
    rangeTask.promise = Promise.resolve(opened);
    getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport }) => {
      if (!init.range) return { promise: Promise.resolve(whole) };
      transport = init.range;
      return rangeTask;
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(getPdfDocument("/big.pdf")).resolves.toBe(opened);
    transport!.requestDataRange(65536, 131072);
    await vi.waitFor(() => expect(rangeTask.destroy).toHaveBeenCalled());
    await expect(getPdfDocument("/big.pdf")).resolves.toBe(whole);
    expect(getDocumentMock).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("reads whole once after a failure, then tries ranges again (v47 review §3.3-4)", async () => {
    let failRanges = true;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "pdf_byte_length") return RANGE_READ_MIN_BYTES * 2;
      if (cmd === "read_file_range") {
        if (failRanges) throw new Error("timed out");
        return new Uint8Array([1]).buffer;
      }
      if (cmd === "read_file_bytes") return [37, 80, 68, 70];
      throw new Error(`unexpected ${cmd}`);
    });
    let transport: FakeRangeTransport | undefined;
    const rangeTask = () => {
      const task = { promise: undefined as unknown, destroy: vi.fn(async () => {}) };
      task.promise = Promise.resolve({ numPages: 2, loadingTask: task });
      return task;
    };
    const whole = fakeDoc();
    getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport }) => {
      if (!init.range) return { promise: Promise.resolve(whole) };
      transport = init.range;
      return rangeTask();
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = await getPdfDocument("/big.pdf");
    transport!.requestDataRange(65536, 131072);
    await vi.waitFor(() => expect((first as { loadingTask: { destroy: () => void } }).loadingTask.destroy).toHaveBeenCalled());
    await expect(getPdfDocument("/big.pdf")).resolves.toBe(whole);
    // The file is opened again later: one timeout no longer means whole reads for the session.
    failRanges = false;
    clearPdfCache("/big.pdf");
    const again = await getPdfDocument("/big.pdf");
    expect(again).not.toBe(whole);
    expect(getDocumentMock.mock.calls.filter(([init]) => (init as { range?: unknown }).range)).toHaveLength(2);
    warn.mockRestore();
  });

  it("counts a range read that never answers as failed, and reads the file whole (47.0)", async () => {
    vi.useFakeTimers();
    try {
      const doc = fakeDoc();
      invokeMock.mockImplementation((cmd: string) => {
        if (cmd === "pdf_byte_length") return Promise.resolve(RANGE_READ_MIN_BYTES * 2);
        if (cmd === "read_file_range") return new Promise(() => {});
        if (cmd === "read_file_bytes") return Promise.resolve([37, 80, 68, 70]);
        return Promise.reject(new Error(`unexpected ${cmd}`));
      });
      getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport }) => {
        if (!init.range) return { promise: Promise.resolve(doc) };
        init.range.requestDataRange(0, 65536);
        return { promise: new Promise(() => {}), destroy: vi.fn(async () => {}) };
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const loading = getPdfDocument("/big.pdf");
      await vi.advanceTimersByTimeAsync(RANGE_READ_TIMEOUT_MS + 1);
      await expect(loading).resolves.toBe(doc);
      warn.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a reply that arrives after pdf.js aborted the transport", async () => {
    let answer!: (b: ArrayBuffer) => void;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "pdf_byte_length") return Promise.resolve(RANGE_READ_MIN_BYTES * 2);
      if (cmd === "read_file_range") return new Promise((r) => (answer = r));
      return Promise.reject(new Error(`unexpected ${cmd}`));
    });
    let transport: FakeRangeTransport | undefined;
    getDocumentMock.mockImplementation((init: { range?: FakeRangeTransport }) => {
      transport = init.range;
      return { promise: Promise.resolve(fakeDoc()), destroy: vi.fn() };
    });
    await getPdfDocument("/big.pdf");
    transport!.requestDataRange(0, 3);
    transport!.abort();
    answer(new Uint8Array([1, 2, 3]).buffer);
    await new Promise((r) => setTimeout(r, 0));
    expect(transport!.ranges).toHaveLength(0);
  });
});
