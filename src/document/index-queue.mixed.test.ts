import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ocrEnabled: false,
  ocrCurrent: null as number | null,
  visionPages: [] as number[],
}));

vi.mock("../lib/ocr/ocr-service", () => ({
  ocrEnabled: () => h.ocrEnabled,
  cachedOcrPage: () => undefined,
  ocrPage: vi.fn(async () => new Promise(() => {})),
  ocrQueueState: () => ({ current: h.ocrCurrent, queued: 0 }),
  subscribeOcrQueue: () => () => {},
  cancelQueuedOcr: vi.fn(() => 0),
}));
vi.mock("../lib/ocr/figure-text", () => ({ readFigureText: vi.fn(async () => {}) }));
vi.mock("../lib/pdf", () => ({
  readAuthorizedFileBytes: vi.fn(async () => new Uint8Array([1])),
  renderPageToJpegBytes: vi.fn(async (_p: string, page: number) => {
    h.visionPages.push(page);
    return new Uint8Array([2]);
  }),
  VISION_MAX_EDGE: 1024,
  VISION_QUALITY: 0.8,
}));
vi.mock("../model/vision", () => ({
  visionRole: vi.fn(async () => ({ key: true })),
  assertRoleKey: vi.fn(),
  readImage: vi.fn(async () => "fresh vision transcription of the page"),
}));
vi.mock("../lib/llm-errors", async (orig) => ({ ...(await orig<object>()), formatLlmError: vi.fn(() => "err") }));
vi.mock("../lib/index-store", () => ({ rememberIndexedPage: vi.fn(), forgetIndexedPages: vi.fn(async () => {}), flushIndexStore: vi.fn(async () => {}) }));
vi.mock("../lib/usage-tracker", () => ({ recordVisionCall: vi.fn() }));

const { docCache } = await import("../lib/doc-cache");
const { reindexDocument, scheduleIndex, readingProgress, cancelIndex } = await import("./index-queue");

beforeEach(() => {
  h.visionPages.length = 0;
  h.ocrEnabled = false;
  h.ocrCurrent = null;
});

describe("re-index in a mixed document", () => {
  it("re-scans the vision pages, not the first N pages whatever they are", async () => {
    const path = "/mixed.pdf";
    cancelIndex(path);
    // Pages 1–50 have a text layer; pages 51–60 are scans the vision model read.
    const pages = Array.from({ length: 60 }, (_, i) => ({
      page: i + 1,
      text: i < 50 ? `native text layer of page ${i + 1} here` : `old vision text of page ${i + 1} here`,
      source: (i < 50 ? "native" : "vision") as "native" | "vision",
    }));
    docCache.set({ path, name: "mixed.pdf", kind: "pdf", pages, totalPages: 60, stamp: "s" });
    const scheduled = reindexDocument(path);
    // As long as it takes on a busy machine (55.0), and then a moment for a page too many.
    await vi.waitFor(() => expect(h.visionPages.length).toBeGreaterThanOrEqual(10), { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 50));
    // The reader is told how many pages are re-scanned, and those are the vision pages.
    expect(scheduled).toBe(10);
    expect(h.visionPages.sort((a, b) => a - b)).toEqual([51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
    docCache.remove(path);
  });
});

describe("reading line for a resumed scan", () => {
  it("never shows a page position past its own total", async () => {
    const path = "/scan300.pdf";
    h.ocrEnabled = true; // OCR hangs: the sweep sits on its first pages
    const pages = Array.from({ length: 300 }, (_, i) => ({ page: i + 1, text: "", source: "native" as const }));
    docCache.set({ path, name: "scan300.pdf", kind: "pdf", pages, totalPages: 300, stamp: "s" });
    scheduleIndex(docCache.get(path)!, { startPage: 120 });
    await new Promise((r) => setTimeout(r, 10));
    const p = readingProgress(path);
    expect(p?.state).toBe("reading");
    // en: "Reading page {{page}} of {{count}}" — was "Reading page 122 of 50".
    if (p?.state === "reading") {
      expect(p.total).toBe(50);
      expect(p.done).toBeGreaterThanOrEqual(1);
      expect(p.done).toBeLessThanOrEqual(p.total);
      expect(p.page).toBeGreaterThan(50); // the page actually being read, past the native ones
    }
    cancelIndex(path);
    docCache.remove(path);
  });
});
