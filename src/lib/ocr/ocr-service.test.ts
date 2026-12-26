import { NATIVE_SECTION } from "./ocr-store";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The OCR service (v31): pages are read in Rust by the native engine, one at
 * a time with readers ahead of the sweep, and kept in the engine's section of
 * the document's cache file. When the engine does not load, nothing is read.
 */
const disk = new Map<string, string>();
let available = true;
/** When set, a native page never comes back: a stalled recognition. */
let hang = false;
/** When set, each native page waits for `release()`: to see the queue's order. */
let gated = false;
let gates: Array<() => void> = [];
const release = () => gates.shift()?.();
/** Whether `ocr_cache_write` fails. */
let writes: "ok" | "fail" = "ok";
let failPage: number | null = null;
const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
vi.mock("../invoke-cmd", () => ({
  invokeCmd: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (cmd === "ocr_cache_read") return disk.get(args.identity as string) ?? null;
    if (cmd === "ocr_cache_write" && writes === "fail") throw new Error("disk full");
    if (cmd === "ocr_cache_write") disk.set(args.identity as string, args.json as string);
    if (cmd === "ocr_native_status") return { available, revision: "oar-ocr-v0.7.0" };
    if (cmd === "ocr_native_page" && hang) return new Promise(() => {});
    if (cmd === "ocr_native_page" && gated) await new Promise<void>((r) => gates.push(r));
    if (cmd === "ocr_native_page") {
      if (failPage !== null && args.page === failPage) throw new Error("oversized bitmap");
      // One line, 200 px wide at 200 dpi on a Letter page: pixel → PDF as pdf.js would.
      const s = 72 / 200;
      return {
        page: args.page,
        width: 1700,
        height: 2200,
        toPdf: [s, 0, 0, -s, 0, 792],
        lines: [{ text: "Native reading here", confidence: 0.97, quad: [[200, 300], [800, 300], [800, 340], [200, 340]] }],
        confidence: 0.97,
        ms: 5,
      };
    }
    if (cmd === "ocr_native_pages") {
      if (gated) await new Promise<void>((r) => gates.push(r));
      const pages = args.pages as number[];
      if (failPage !== null && pages.includes(failPage)) throw new Error("oversized bitmap");
      const s = 72 / 200;
      return pages.map((page) => ({
        page,
        width: 1700,
        height: 2200,
        toPdf: [s, 0, 0, -s, 0, 792],
        lines: [{ text: `Batch page ${page}`, confidence: 0.97, quad: [[200, 300], [800, 300], [800, 340], [200, 340]] }],
        confidence: 0.97,
        ms: 5,
      }));
    }
    return null;
  }),
}));
vi.mock("../runtime", () => ({ isTauriRuntime: () => true }));
/** The version of the file the app has committed: during a reload, still the old one. */
const committed = vi.hoisted(() => ({ stamp: "stamp-1" }));
vi.mock("../doc-cache", () => ({ docCache: { get: () => ({ kind: "pdf", stamp: committed.stamp }) } }));

const { __resetOcrServiceForTests, cancelQueuedOcr, configureOcr, flushOcr, forgetOcr, ocrEnabled, ocrPage, ocrQueueState, onEngine, restoreOcr } =
  await import("./ocr-service");
const { __resetNativeOcrForTests, calibrated, recognizeNativeRegion } = await import("./ocr-native");
const { OCR_TRUSTED_CONFIDENCE } = await import("./ocr-result");

const PATH = "/scan.pdf";
const ID = "fnv1a64:feedface:200";
const REGION = { x: 60, y: 675, width: 150, height: 40 };

beforeEach(() => {
  disk.clear();
  calls.length = 0;
  available = true;
  hang = false;
  gated = false;
  gates = [];
  writes = "ok";
  failPage = null;
  committed.stamp = "stamp-1";
  __resetOcrServiceForTests();
  __resetNativeOcrForTests();
  configureOcr({ enabled: true });
});

describe("local OCR with the native engine (v31)", () => {
  it("reads the page in Rust, pinned to the open snapshot, and lays out its words", async () => {
    await restoreOcr(PATH, ID);
    const read = await ocrPage(PATH, 3);
    expect(read?.text).toBe("Native reading here");
    expect(read?.items.map((i) => i.text)).toEqual(["Native", "reading", "here"]);
    // In PDF points: 200 px at 200 dpi is 72 pt; the line's top at 300 px is 792 − 108 pt.
    expect(read!.items[0]!.rect.x).toBeCloseTo(72, 1);
    expect(read!.items[0]!.rect.y + read!.items[0]!.rect.height).toBeCloseTo(792 - 108, 1);
    expect(calls.find((c) => c.cmd === "ocr_native_page")?.args).toMatchObject({ path: PATH, page: 3, expectedStamp: "stamp-1", dpi: 300 });
  });

  it("keeps its readings in its own section, and neither reads nor carries tesseract's (D4)", async () => {
    // A file tesseract wrote before v31.
    disk.set(ID, JSON.stringify({ v: 2, sections: { eng: [{ p: 1, c: 80, ms: 1, t: "old tesseract text", w: [], b: [] }] } }));
    expect(await restoreOcr(PATH, ID)).toEqual([]);
    await ocrPage(PATH, 1);
    await flushOcr(PATH);
    const file = JSON.parse(disk.get(ID)!) as { sections: Record<string, unknown[]> };
    expect(Object.keys(file.sections)).toEqual([NATIVE_SECTION]);

    __resetOcrServiceForTests();
    const back = await restoreOcr(PATH, ID);
    expect(back.map((p) => p.text)).toEqual(["Native reading here"]);
  });

  it("keeps an encrypted PDF's readings in memory and never writes them (43)", async () => {
    disk.set(ID, JSON.stringify({ v: 2, sections: { [NATIVE_SECTION]: [] } }));
    expect(await restoreOcr(PATH, ID, "stamp-1", true)).toEqual([]);
    expect(calls.some((c) => c.cmd === "ocr_cache_read")).toBe(false);
    expect((await ocrPage(PATH, 1))?.text).toBe("Native reading here");
    await flushOcr(PATH);
    // A later restore without the flag (switching back to the tab) keeps it memory-only.
    await restoreOcr(PATH, ID, "stamp-1");
    await ocrPage(PATH, 2);
    await flushOcr(PATH);
    expect(calls.some((c) => c.cmd === "ocr_cache_write")).toBe(false);
    // What was read is still served from memory.
    expect((await ocrPage(PATH, 1))?.text).toBe("Native reading here");
  });

  it("reads again what the engine read before its layout and confidence changed (Codex on #179)", async () => {
    // Written by the first native build: raw confidence, tables as prose.
    disk.set(ID, JSON.stringify({ v: 2, sections: { native: [{ p: 1, c: 92, ms: 1, t: "old native text", w: [], b: [] }] } }));
    expect(await restoreOcr(PATH, ID)).toEqual([]);
    expect((await ocrPage(PATH, 1))?.text).toBe("Native reading here");
  });

  it("reads nothing, and says scans cannot be read here, when the engine does not load", async () => {
    available = false;
    // The engine is asked once a session; this session it did not load.
    __resetOcrServiceForTests();
    __resetNativeOcrForTests();
    configureOcr({ enabled: true });
    expect(await restoreOcr(PATH, ID)).toEqual([]);
    expect(await ocrPage(PATH, 2)).toBeNull();
    expect(ocrEnabled()).toBe(false);
    expect(calls.some((c) => c.cmd === "ocr_native_page")).toBe(false);
  });

  it("gives back what was read before without loading the engine, which the first page waited for (53.0)", async () => {
    await restoreOcr(PATH, ID);
    await ocrPage(PATH, 3);
    await flushOcr(PATH);
    calls.length = 0;
    available = false;
    __resetOcrServiceForTests();
    __resetNativeOcrForTests();
    configureOcr({ enabled: true });
    expect((await restoreOcr(PATH, ID)).map((p) => p.page)).toEqual([3]);
    expect(calls.some((c) => c.cmd === "ocr_native_status")).toBe(false);
  });

  it("reads nothing when the reader turned it off", async () => {
    configureOcr({ enabled: false });
    expect(await ocrPage(PATH, 2)).toBeNull();
    expect(ocrEnabled()).toBe(false);
  });
});

describe("a region drawn on a scan (v31 A9)", () => {
  it("is read on its own, at the engine's highest resolution, pinned to the open snapshot", async () => {
    const text = await recognizeNativeRegion(PATH, 2, { x: 60, y: 675, width: 150, height: 40 });
    expect(text).toBe("Native reading here");
    expect(calls.find((c) => c.cmd === "ocr_native_page")?.args).toEqual({
      path: PATH,
      page: 2,
      dpi: 400,
      expectedStamp: "stamp-1",
      region: [60, 675, 150, 40],
    });
  });
});

describe("native confidence on tesseract's scale (v31 A7, A8)", () => {
  it("calls a clean page trusted and a misread one poor, by the threshold both engines share", async () => {
    // Clean corpus pages: 97–99.8. JPEG-damaged pages that misread a character in twelve: 90–92.
    for (const clean of [97, 99.8]) expect(calibrated(clean)).toBeGreaterThanOrEqual(OCR_TRUSTED_CONFIDENCE);
    for (const poor of [90.4, 92.3]) expect(calibrated(poor)).toBeLessThan(OCR_TRUSTED_CONFIDENCE);
    expect(calibrated(10)).toBe(0);
    expect(calibrated(100)).toBe(100);
    await restoreOcr(PATH, ID);
    // The mock's line reads at 0.97.
    expect((await ocrPage(PATH, 3))?.confidence).toBeCloseTo(calibrated(97), 5);
  });
});

describe("native OCR under trouble (v31, Codex on #178)", () => {
  it("keeps the pages when a write fails, and writes them at the next flush", async () => {
    await restoreOcr(PATH, ID);
    await ocrPage(PATH, 1);
    writes = "fail";
    await flushOcr(PATH);
    expect(disk.has(ID)).toBe(false);
    writes = "ok";
    await flushOcr(PATH);
    __resetOcrServiceForTests();
    __resetNativeOcrForTests();
    expect((await restoreOcr(PATH, ID)).map((p) => p.page)).toEqual([1]);
  });

  it("reads again what the previous native build laid out as whole lines (Codex on #186)", async () => {
    disk.set(ID, JSON.stringify({ v: 2, sections: { "native-2": [{ p: 1, c: 92, ms: 1, t: "old whole-line text", w: [], b: [] }] } }));
    expect(await restoreOcr(PATH, ID)).toEqual([]);
    expect((await ocrPage(PATH, 1))?.text).toBe("Native reading here");
  });

  it("stops using the engine after a region read times out, and runs no read queued behind it (Codex on #186)", async () => {
    vi.useFakeTimers();
    try {
      await restoreOcr(PATH, ID);
      const stuck = onEngine(PATH, () => new Promise<never>(() => {})).catch((e: Error) => e.message);
      const queued = vi.fn(async () => "figure");
      const behind = onEngine(PATH, queued, { background: true }).catch((e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(91_000);
      expect(await stuck).toBe("OCR timed out");
      expect(await behind).toBe("OCR off");
      expect(queued).not.toHaveBeenCalled();
      expect(ocrEnabled()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops using the engine for the session after a page times out", async () => {
    vi.useFakeTimers();
    try {
      hang = true;
      await restoreOcr(PATH, ID);
      const stuck = ocrPage(PATH, 1);
      await vi.advanceTimersByTimeAsync(91_000);
      expect(await stuck).toBeNull();
      hang = false;
      expect(await ocrPage(PATH, 2)).toBeNull();
      expect(ocrEnabled()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("one page at a time, readers first", () => {
  it("reads a page someone is waiting on before the sweep's, and cancels only what has not started", async () => {
    await restoreOcr(PATH, ID);
    gated = true;
    const order: number[] = [];
    const track = (p: Promise<{ page: number } | null>) => p.then((r) => r && order.push(r.page));
    const first = track(ocrPage(PATH, 1, { background: true }));
    const swept = track(ocrPage(PATH, 2, { background: true }));
    const dropped = ocrPage(PATH, 4, { background: true });
    const asked = track(ocrPage(PATH, 3));
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    // The sweep's first page is being read; one engine, so nothing else starts.
    expect(ocrQueueState(PATH)).toEqual({ current: 1, queued: 3 });
    expect(cancelQueuedOcr(PATH)).toBe(3);
    expect(await dropped).toBeNull();
    // Cancelled pages can be asked for again; the reader's goes first.
    const again = track(ocrPage(PATH, 2, { background: true }));
    const reasked = track(ocrPage(PATH, 3));
    for (let i = 0; i < 3; i++) {
      release();
      await vi.waitFor(() => expect(order).toHaveLength(i + 1));
    }
    await Promise.all([first, swept, asked, again, reasked]);
    expect(order).toEqual([1, 3, 2]);
  });

  it("queues a region read on the one engine, ahead of the sweep, and a figure read behind it (v31.1)", async () => {
    await restoreOcr(PATH, ID);
    gated = true;
    const order: string[] = [];
    const page1 = ocrPage(PATH, 1, { background: true }).then(() => order.push("page 1"));
    const page2 = ocrPage(PATH, 2, { background: true }).then(() => order.push("page 2"));
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const figure = onEngine(PATH, () => recognizeNativeRegion(PATH, 5, REGION), { background: true }).then(() => order.push("figure"));
    const region = onEngine(PATH, () => recognizeNativeRegion(PATH, 1, REGION)).then(() => order.push("region"));
    await Promise.resolve();
    // Page 1 holds the engine: nothing else reaches Rust until it is done.
    expect(gates).toHaveLength(1);
    expect(ocrQueueState(PATH)).toEqual({ current: 1, queued: 1 });
    for (let i = 0; i < 4; i++) {
      release();
      await vi.waitFor(() => expect(order).toHaveLength(i + 1));
    }
    await Promise.all([page1, page2, figure, region]);
    expect(order).toEqual(["page 1", "region", "page 2", "figure"]);
  });

  it("drops a queued engine read when the document closes", async () => {
    await restoreOcr(PATH, ID);
    gated = true;
    void ocrPage(PATH, 1);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const region = onEngine(PATH, () => recognizeNativeRegion(PATH, 1, REGION));
    forgetOcr(PATH);
    await expect(region).rejects.toThrow();
    release();
  });
});

describe("a page read while a reload is loading (v31.2)", () => {
  it("is the old file's: neither shown nor saved for the new one, and read again once it commits", async () => {
    await restoreOcr(PATH, ID, "stamp-1");
    forgetOcr(PATH);
    // The reload stages the new version (stamp-2); the app still shows, and the engine still reads, stamp-1.
    await restoreOcr(PATH, "fnv1a64:new:200", "stamp-2");
    expect(await ocrPage(PATH, 1)).toBeNull();
    await flushOcr(PATH);
    expect(disk.has("fnv1a64:new:200")).toBe(false);
    committed.stamp = "stamp-2";
    expect((await ocrPage(PATH, 1))?.text).toBe("Native reading here");
  });
});

describe("background PDF batching (41.0)", () => {
  it("coalesces queued background PDF pages into a single ocr_native_pages IPC call", async () => {
    await restoreOcr(PATH, ID);
    gated = true;
    const p1 = ocrPage(PATH, 1, { background: true });
    const p2 = ocrPage(PATH, 2, { background: true });
    const p3 = ocrPage(PATH, 3, { background: true });
    const p4 = ocrPage(PATH, 4, { background: true });
    // Page 1 started alone; pages 2-4 sit queued behind it.
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    release();
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    release();
    const results = await Promise.all([p1, p2, p3, p4]);
    expect(results.map((r) => r?.text)).toEqual([
      "Native reading here",
      "Batch page 2",
      "Batch page 3",
      "Batch page 4",
    ]);
    const batchCall = calls.find((c) => c.cmd === "ocr_native_pages");
    expect(batchCall?.args).toMatchObject({ path: PATH, pages: [2, 3, 4], dpi: 300 });
  });

  it("retries healthy pages individually when one page in a batch fails with a non-timeout error", async () => {
    await restoreOcr(PATH, ID);
    gated = true;
    failPage = 3;
    const p1 = ocrPage(PATH, 1, { background: true });
    const p2 = ocrPage(PATH, 2, { background: true });
    const p3 = ocrPage(PATH, 3, { background: true });
    const p4 = ocrPage(PATH, 4, { background: true });
    // Release p1, then batch [2,3,4] (throws), then fallback single calls for 2, 3, 4.
    for (let i = 0; i < 5; i += 1) {
      await vi.waitFor(() => expect(gates.length).toBeGreaterThanOrEqual(1));
      release();
    }
    const results = await Promise.all([p1, p2, p3, p4]);
    expect(results.map((r) => r?.text ?? null)).toEqual([
      "Native reading here",
      "Native reading here",
      null,
      "Native reading here",
    ]);
  });
});

