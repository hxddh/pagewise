import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ocrEnabled: false,
  ocrCurrent: null as number | null,
  visionPages: [] as number[],
}));

vi.mock("../lib/ocr/ocr-service", () => ({
  ocrEnabled: () => h.ocrEnabled,
  cachedOcrPage: () => undefined,
  ocrPage: vi.fn(async (_p: string, page: number) => ({ page, text: `recognised words on page ${page} of the scan`, confidence: 95, items: [], ms: 1 })),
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
vi.mock("../lib/settings", () => ({ loadVisionSettings: vi.fn(async () => ({ provider: "openai", model: "gpt-4o-mini", apiKey: "sk" })) }));
vi.mock("../lib/model-capabilities", () => ({ canSeeWith: () => true }));
vi.mock("../lib/llm", () => ({ assertApiKeyForAgent: vi.fn(), formatLlmError: vi.fn(() => "err") }));
vi.mock("../lib/vision-api", () => ({ generateVisionText: vi.fn(async () => "fresh vision transcription of the page") }));
vi.mock("../lib/index-store", () => ({ rememberIndexedPage: vi.fn(), forgetIndexedPages: vi.fn(async () => {}), flushIndexStore: vi.fn(async () => {}) }));
vi.mock("../lib/usage-tracker", () => ({ recordVisionCall: vi.fn() }));

const { docCache } = await import("../lib/doc-cache");
const { scheduleIndex, readingProgress, cancelIndex, ensurePageIndexed, subscribeReadingProgress } = await import("./index-queue");

beforeEach(() => {
  h.visionPages.length = 0;
  h.ocrEnabled = false;
  h.ocrCurrent = null;
});

describe("reading line after the sweep hit its cap", () => {
  it("stops saying pages are left once they have been read", async () => {
    const path = "/scan60.pdf";
    h.ocrEnabled = true;
    const pages = Array.from({ length: 60 }, (_, i) => ({ page: i + 1, text: "", source: "native" as const }));
    docCache.set({ path, name: "scan60.pdf", kind: "pdf", pages, totalPages: 60, stamp: "s" });
    scheduleIndex(docCache.get(path)!);
    await vi.waitFor(() => expect(readingProgress(path)?.state).toBe("stopped"));
    expect(readingProgress(path)).toMatchObject({ read: 50, total: 50, left: 10 });
    // The reader scrolls through pages 51–60: each is read on demand, and the line hears of it.
    const notified = vi.fn();
    const unsubscribe = subscribeReadingProgress(notified);
    for (let p = 51; p <= 55; p++) await ensurePageIndexed(path, p);
    expect(notified).toHaveBeenCalled();
    expect(readingProgress(path)).toMatchObject({ state: "stopped", left: 5 });
    for (let p = 56; p <= 60; p++) await ensurePageIndexed(path, p);
    unsubscribe();
    expect(docCache.getPages(path).filter((p) => p.text.trim().length < 20)).toHaveLength(0);
    // Every page now has text: no "10 pages left, read on demand", no "read the rest".
    expect(readingProgress(path)).toBeNull();
    cancelIndex(path);
    docCache.remove(path);
  });
});
