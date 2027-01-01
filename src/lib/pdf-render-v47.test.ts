// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Rendering correctness and memory (v47 review §2.6–§2.9, §3.3-3/4): the
 * snapshot a cached document was read at, late paints, page cleanup and the
 * canvas size cap.
 */

const getDocumentMock = vi.fn();
const invokeMock = vi.fn();

vi.mock("./runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("./pdf-loader", () => ({
  getSharedPdfWorker: () => undefined,
  getPdfJs: async () => ({ getDocument: getDocumentMock, TextLayer: class {
      textDivs = [];
      container: HTMLElement;
      constructor(o: { container: HTMLElement }) {
        this.container = o.container;
      }
      async render() {
        this.container.innerHTML = "<span>words</span>";
      }
      update() {}
      cancel() {}
    } }),
  pdfCMapUrl: () => "/cmaps/",
  pdfStandardFontUrl: () => "/fonts/",
  pdfWasmUrl: () => "/wasm/",
  pdfIccUrl: () => "/iccs/",
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
  Channel: class {},
}));

import {
  __resetPdfForTests,
  clearPdfCache,
  getPdfDocument,
  MAX_CACHED_BITMAP_BYTES,
  measurePages,
  onDevicePixelRatioChange,
  pinPdfSnapshot,
  renderPageArea,
  renderPageToCanvas,
  renderTextLayer,
  retainPdfPage,
  tryApplyCachedPage,
} from "./pdf";
import { areaToDraw, cappedOutputScale, clipToPage, covers, isBlurredByCap, MAX_AREA_PIXELS, MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE } from "./canvas-cap";

interface FakeTask {
  promise: Promise<void>;
  cancel: () => void;
  finish: () => void;
  isWorkerRendering: boolean;
}

function fakePage(n: number, size = { w: 612, h: 792 }, autoFinish = true) {
  const tasks: FakeTask[] = [];
  return {
    pageNumber: n,
    tasks,
    getViewport: ({ scale }: { scale: number }) => ({ width: size.w * scale, height: size.h * scale, scale }),
    render: vi.fn(() => {
      let finish!: () => void;
      let fail!: (e: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        finish = res;
        fail = rej;
      });
      const task: FakeTask = {
        promise,
        finish,
        isWorkerRendering: false,
        cancel: () => fail(Object.assign(new Error("cancelled"), { name: "RenderingCancelledException" })),
      };
      tasks.push(task);
      if (autoFinish) finish();
      return task;
    }),
    cleanup: vi.fn(() => true),
  };
}
type Page = ReturnType<typeof fakePage>;

function fakeDoc(pages: Page[], tag = "") {
  return {
    tag,
    numPages: pages.length,
    loadingTask: { destroy: vi.fn(async () => {}) },
    getPage: vi.fn(async (p: number) => pages[p - 1]!),
  };
}

const drawImage = vi.fn();
beforeEach(() => {
  invokeMock.mockImplementation(async (cmd: string) =>
    cmd === "read_file_bytes" ? new Uint8Array([0x25, 0x50, 0x44, 0x46]) : null,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        setTransform() {},
        clearRect() {},
        drawImage,
        imageSmoothingEnabled: false,
      }) as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal("createImageBitmap", async (c: HTMLCanvasElement) => ({ width: c.width, height: c.height, close: vi.fn() }));
});

afterEach(() => {
  __resetPdfForTests();
  getDocumentMock.mockReset();
  invokeMock.mockReset();
  drawImage.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

it("ends a page's last line as it ends the others, so a copy over the page break keeps its words apart (56.0)", async () => {
  const page = Object.assign(fakePage(1), { getTextContent: async () => ({ items: [], styles: {}, lang: null }) });
  getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
  const layer = document.createElement("div");
  await renderTextLayer("/end.pdf", 1, 1, layer);
  expect(layer.innerHTML).toBe('<span>words</span><br role="presentation">');
});

describe("the text layer is laid out in the language it was measured in (53.0)", () => {
  it.each([
    ["en-GB", "en-GB"],
    ["zh-CN", "zh-CN"],
    [null, ""],
  ])("a page that says %s", async (lang, expected) => {
    document.documentElement.lang = "zh-CN";
    const page = { ...fakePage(1), getTextContent: async () => ({ items: [], styles: {}, lang }) };
    getDocumentMock.mockReturnValueOnce({ promise: Promise.resolve(fakeDoc([page as never])) });
    const layer = document.createElement("div");
    await renderTextLayer("/r.pdf", 1, 1, layer);
    expect(layer.textContent).toBe("words");
    // Its own attribute, "" too: without one the layer takes the app's.
    expect(layer.getAttribute("lang")).toBe(expected);
  });
});

describe("a silent reload never shows the old file (v47 review §2.6)", () => {
  it("drops a document read at the old pin when the new snapshot is pinned", async () => {
    const s1 = fakeDoc([fakePage(1)], "S1");
    const s2 = fakeDoc([fakePage(1)], "S2");
    getDocumentMock.mockReturnValueOnce({ promise: Promise.resolve(s1) }).mockReturnValueOnce({ promise: Promise.resolve(s2) });

    pinPdfSnapshot("/r.pdf", "S1");
    clearPdfCache("/r.pdf");
    // Between the clear and the new pin a queued render reopens the file at the old pin.
    await expect(getPdfDocument("/r.pdf")).resolves.toBe(s1);
    pinPdfSnapshot("/r.pdf", "S2");
    const after = await getPdfDocument("/r.pdf");
    expect(after).not.toBe(s1);
    expect(after).toBe(s2);
    expect(s1.loadingTask.destroy).toHaveBeenCalled();
    const stamps = invokeMock.mock.calls.filter(([c]) => c === "read_file_bytes").map(([, a]) => (a as { expectedStamp?: string }).expectedStamp);
    expect(stamps).toEqual(["S1", "S2"]);
  });

  it("keeps the document when the pin names the snapshot it was read at", async () => {
    const s1 = fakeDoc([fakePage(1)], "S1");
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(s1) });
    pinPdfSnapshot("/r.pdf", "S1");
    await getPdfDocument("/r.pdf");
    pinPdfSnapshot("/r.pdf", "S1");
    await expect(getPdfDocument("/r.pdf")).resolves.toBe(s1);
    expect(getDocumentMock).toHaveBeenCalledTimes(1);
  });

  it("clearPdfCache(path) drops that path's queued renders and stops the one painting", async () => {
    const p1 = fakePage(1, undefined, false);
    const p2 = fakePage(2);
    const doc = fakeDoc([p1, p2]);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(doc) });
    const first = renderPageToCanvas("/q.pdf", 1, document.createElement("canvas"), 1, "high", "crisp", "k");
    const second = renderPageToCanvas("/q.pdf", 2, document.createElement("canvas"), 1, "high", "crisp", "k");
    await vi.waitFor(() => expect(p1.tasks).toHaveLength(1));
    clearPdfCache("/q.pdf");
    await expect(first).resolves.toMatchObject({ cancelled: true });
    await expect(second).resolves.toMatchObject({ cancelled: true });
    expect(p2.render).not.toHaveBeenCalled();
  });
});

describe("a late paint does not overwrite what is on the canvas (v47 review §2.7)", () => {
  it("a cached raster applied while an older render runs stays on the canvas", async () => {
    const page = fakePage(1);
    const doc = fakeDoc([page]);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(doc) });
    const canvas = document.createElement("canvas");
    // Paint at scale 1, cached under "k1".
    await renderPageToCanvas("/c.pdf", 1, canvas, 1, "high", "crisp", "k1");
    const w1 = canvas.width;
    const css1 = canvas.style.width;
    // A zoom to 2 starts; it is still rendering when the reader zooms back.
    page.render.mockImplementationOnce(() => {
      let finish!: () => void;
      let fail!: (e: unknown) => void;
      const promise = new Promise<void>((res, rej) => ((finish = res), (fail = rej)));
      const task = { promise, finish, isWorkerRendering: false, cancel: () => fail(Object.assign(new Error("x"), { name: "RenderingCancelledException" })) };
      page.tasks.push(task);
      return task;
    });
    let stale = false;
    const zoomed = renderPageToCanvas("/c.pdf", 1, canvas, 2, "high", "crisp", "k2", () => stale);
    await vi.waitFor(() => expect(page.tasks).toHaveLength(2));
    stale = true;
    expect(tryApplyCachedPage("/c.pdf", 1, "k1", "crisp", canvas)).toBe(true);
    drawImage.mockClear();
    page.tasks[1]!.finish();
    await expect(zoomed).resolves.toMatchObject({ cancelled: true });
    expect(canvas.width).toBe(w1);
    expect(canvas.style.width).toBe(css1);
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("a render whose slot went stale is not copied to the canvas", async () => {
    const page = fakePage(1, undefined, false);
    const doc = fakeDoc([page]);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(doc) });
    const canvas = document.createElement("canvas");
    canvas.width = 10;
    canvas.height = 10;
    canvas.style.width = "10px";
    let stale = false;
    const run = renderPageToCanvas("/c.pdf", 1, canvas, 1, "high", "crisp", "k", () => stale);
    await vi.waitFor(() => expect(page.tasks).toHaveLength(1));
    stale = true;
    page.tasks[0]!.finish();
    await expect(run).resolves.toMatchObject({ cancelled: true });
    expect(canvas.width).toBe(10);
    expect(canvas.style.width).toBe("10px");
    expect(drawImage).not.toHaveBeenCalled();
  });
});

describe("pages nobody shows are cleaned up (v47 review §2.8)", () => {
  it("cleans a page up when its slot lets go, and not while it is held", async () => {
    const page = fakePage(1);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    const release = retainPdfPage("/m.pdf", 1);
    await renderPageToCanvas("/m.pdf", 1, document.createElement("canvas"), 1, "high", "crisp", "k");
    await flush();
    expect(page.cleanup).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(page.cleanup).toHaveBeenCalledTimes(1));
    expect((globalThis as { __pagewiseCounters?: Record<string, number> }).__pagewiseCounters?.livePages).toBe(0);
  });

  it("never cleans up a page with a render in flight; cleans it once that render ends", async () => {
    const page = fakePage(1, undefined, false);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    const release = retainPdfPage("/m.pdf", 1);
    const run = renderPageToCanvas("/m.pdf", 1, document.createElement("canvas"), 1, "high", "crisp", "k");
    await vi.waitFor(() => expect(page.tasks).toHaveLength(1));
    release();
    await flush();
    expect(page.cleanup).not.toHaveBeenCalled();
    page.tasks[0]!.finish();
    await run;
    await vi.waitFor(() => expect(page.cleanup).toHaveBeenCalledTimes(1));
  });

  it("paints a cleaned-up page again when the reader comes back", async () => {
    const page = fakePage(1);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    let release = retainPdfPage("/m.pdf", 1);
    await renderPageToCanvas("/m.pdf", 1, document.createElement("canvas"), 1, "high", "crisp", "k1");
    release();
    await vi.waitFor(() => expect(page.cleanup).toHaveBeenCalledTimes(1));
    release = retainPdfPage("/m.pdf", 1);
    const canvas = document.createElement("canvas");
    await expect(renderPageToCanvas("/m.pdf", 1, canvas, 1.5, "high", "crisp", "k2")).resolves.toMatchObject({ cacheHit: false });
    expect(page.render).toHaveBeenCalledTimes(2);
    expect(canvas.width).toBeGreaterThan(0);
    release();
  });

  it("measuring pages holds none of them", async () => {
    const pages = [fakePage(1), fakePage(2), fakePage(3)];
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc(pages)) });
    const measured: number[] = [];
    await measurePages("/m.pdf", [1, 2, 3], (batch) => measured.push(...batch.map((b) => b.page)));
    expect(measured).toEqual([1, 2, 3]);
    // Measuring renders nothing, so it leaves nothing to clean or keep.
    for (const p of pages) expect(p.render).not.toHaveBeenCalled();
    expect((globalThis as { __pagewiseCounters?: Record<string, number> }).__pagewiseCounters?.livePages ?? 0).toBe(0);
  });
});

describe("the canvas size cap (v47 review §2.9)", () => {
  const pixels = (cssW: number, cssH: number, s: number) => Math.round(cssW * s) * Math.round(cssH * s);

  it("a Letter page at 400% × DPR 2 (crisp) stays under the pixel cap", () => {
    const [w, h] = [612 * 4, 792 * 4];
    const s = cappedOutputScale(w, h, 2.5);
    expect(s).toBeLessThan(2.5);
    expect(pixels(w, h, s)).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(Math.round(w * s)).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(Math.round(h * s)).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  });

  it("an A0 page at 400% gets a canvas WebKit can create", () => {
    const [w, h] = [2384 * 4, 3370 * 4];
    const s = cappedOutputScale(w, h, 1.25);
    expect(pixels(w, h, s)).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(Math.round(w * s)).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(Math.round(h * s)).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
  });

  it("leaves an ordinary page at its full output scale", () => {
    expect(cappedOutputScale(612 * 1.5, 792 * 1.5, 2.5)).toBe(2.5);
  });

  it("paints a Letter page at 400% on a 2× screen within the cap, at its full CSS size", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const page = fakePage(1);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    const canvas = document.createElement("canvas");
    await renderPageToCanvas("/z.pdf", 1, canvas, 4, "high", "crisp", "fixed:4");
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(canvas.style.width).toBe(`${612 * 4}px`);
    expect(canvas.style.height).toBe(`${792 * 4}px`);
  });

  it("keeps a Letter page at 400% on a 1× screen as a copy within a quarter of the cache, so a return is a cache hit", async () => {
    const page = fakePage(1);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    await renderPageToCanvas("/z.pdf", 1, document.createElement("canvas"), 4, "high", "crisp", "fixed:4");
    const back = document.createElement("canvas");
    expect(tryApplyCachedPage("/z.pdf", 1, "fixed:4", "crisp", back)).toBe(true);
    expect(back.width * back.height * 4).toBeLessThanOrEqual(MAX_CACHED_BITMAP_BYTES);
    // At least one device pixel per CSS pixel, and the page at its full size.
    expect(back.width).toBeGreaterThanOrEqual(612 * 4);
    expect(back.style.width).toBe(`${612 * 4}px`);
  });

  it("does not keep a copy that would be softer than the screen (400% on a 2× screen)", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const page = fakePage(1);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    await renderPageToCanvas("/z.pdf", 1, document.createElement("canvas"), 4, "high", "crisp", "fixed:4");
    expect(tryApplyCachedPage("/z.pdf", 1, "fixed:4", "crisp", document.createElement("canvas"))).toBe(false);
  });

  it("does not keep a bitmap over a quarter of the cache, nor push the other pages out for it", async () => {
    const small = fakePage(1);
    const huge = fakePage(2, { w: 2384, h: 3370 });
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([small, huge])) });
    await renderPageToCanvas("/z.pdf", 1, document.createElement("canvas"), 1, "high", "crisp", "k");
    await renderPageToCanvas("/z.pdf", 2, document.createElement("canvas"), 4, "high", "crisp", "fixed:4");
    expect(tryApplyCachedPage("/z.pdf", 2, "fixed:4", "crisp", document.createElement("canvas"))).toBe(false);
    expect(tryApplyCachedPage("/z.pdf", 1, "k", "crisp", document.createElement("canvas"))).toBe(true);
  });
});

describe("a device pixel ratio change paints again (v47 review §3.3-3)", () => {
  it("calls back when the resolution query stops matching, and keeps watching", () => {
    const queries: Array<{ media: string; fire: () => void; removed: boolean }> = [];
    vi.stubGlobal("matchMedia", (media: string) => {
      let handler: (() => void) | null = null;
      const q = { media, fire: () => handler?.(), removed: false };
      queries.push(q);
      return {
        media,
        addEventListener: (_: string, fn: () => void) => (handler = fn),
        removeEventListener: () => (q.removed = true),
      };
    });
    const seen = vi.fn();
    const stop = onDevicePixelRatioChange(seen);
    expect(queries).toHaveLength(1);
    vi.stubGlobal("devicePixelRatio", 2);
    queries[0]!.fire();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(queries[0]!.removed).toBe(true);
    expect(queries[1]!.media).toBe("(resolution: 2dppx)");
    queries[1]!.fire();
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
    expect(queries[2]!.removed).toBe(true);
  });
});

describe("the sharp piece of a page over the cap (56.0)", () => {
  const long = { width: 918, height: 21_000 };

  it("is for no ordinary page, and for the ones the cap blurs", () => {
    expect(isBlurredByCap(918, 1188)).toBe(false);
    expect(isBlurredByCap(long.width, long.height)).toBe(true);
    vi.stubGlobal("devicePixelRatio", 2);
    expect(isBlurredByCap(918, 1188)).toBe(false);
    expect(isBlurredByCap(612 * 4, 792 * 4)).toBe(true);
  });

  it("is what is seen and a little more, on whole pixels, within its own bound", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const seen = clipToPage({ left: -40, top: 5001, width: 1000, height: 900 }, long)!;
    expect(seen).toEqual({ left: 0, top: 5001, width: 918, height: 900 });
    const area = areaToDraw(seen, long);
    expect(area).toEqual({ left: 0, top: 4700, width: 918, height: 1504 });
    expect(covers(area, seen)).toBe(true);
    expect(covers(area, { ...seen, top: 5400 })).toBe(false);
    expect(clipToPage({ left: 0, top: -900, width: 1000, height: 900 }, long)).toBeNull();
    // A very large window: no more than what is seen, and as sharp as the bound lets it.
    const large = areaToDraw({ left: 0, top: 0, width: 2400, height: 1400 }, { width: 2448, height: 3168 });
    expect(large).toEqual({ left: 0, top: 0, width: 2400, height: 1400 });
  });

  it("draws that piece at the screen's own resolution, and nothing once it is let go", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const page = fakePage(1, { w: 612, h: 14_000 });
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    const area = { left: 0, top: 4000, width: 918, height: 1000 };
    const canvas = document.createElement("canvas");
    expect(await renderPageArea("/long.pdf", 1, canvas, 1.5, long, area, "crisp", new AbortController().signal)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([2295, 2500]);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(MAX_AREA_PIXELS);
    const params = (page.render.mock.calls as unknown as [{ transform: number[] }][])[0]![0];
    expect(params.transform).toEqual([1, 0, 0, 1, -0, -10_000]);
    const stopped = new AbortController();
    stopped.abort();
    expect(await renderPageArea("/long.pdf", 1, canvas, 1.5, long, area, "crisp", stopped.signal)).toBe(false);
    expect(page.render).toHaveBeenCalledTimes(1);
  });

  it("stops a piece under way when the reader scrolls on", async () => {
    const page = fakePage(1, { w: 612, h: 14_000 }, false);
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(fakeDoc([page])) });
    const stop = new AbortController();
    const area = { left: 0, top: 0, width: 918, height: 1000 };
    const run = renderPageArea("/long.pdf", 1, document.createElement("canvas"), 1.5, long, area, "crisp", stop.signal);
    await vi.waitFor(() => expect(page.render).toHaveBeenCalled());
    stop.abort();
    expect(await run).toBe(false);
  });
});
