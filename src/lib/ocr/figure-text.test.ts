import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Text inside figures on text-layer pages (v31 A4): read with the native
 * engine, only the lines inside a figure kept, added to the page's text and
 * runs, stored so the next open does not read again.
 */
const disk = new Map<string, string>();
const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
vi.mock("../invoke-cmd", () => ({
  invokeCmd: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (cmd === "ocr_cache_read") return disk.get(args.identity as string) ?? null;
    if (cmd === "ocr_cache_write") disk.set(args.identity as string, args.json as string);
    if (cmd === "ocr_native_status") return { available: true };
    if (cmd === "ocr_native_page") {
      // 300 dpi on a Letter page; a figure at 72–288 pt across, 400–600 pt up.
      const s = 72 / 300;
      const at = (text: string, x0: number, y0: number) => ({
        text,
        confidence: 0.95,
        quad: [[x0, y0], [x0 + 400, y0], [x0 + 400, y0 + 40], [x0, y0 + 40]],
      });
      return {
        page: args.page,
        width: 2550,
        height: 3300,
        toPdf: [s, 0, 0, -s, 0, 792],
        lines: [
          at("Revenue by region", 400, 1000), // inside: (~144 pt, ~548 pt)
          at("Body text above", 400, 300), // outside the figure
          at("Figure 2", 400, 1100), // inside, but the text layer has it
        ],
        confidence: 0.95,
        ms: 5,
      };
    }
    return null;
  }),
}));
vi.mock("../runtime", () => ({ isTauriRuntime: () => true }));

const { docCache } = await import("../doc-cache");
const { FIGURE_TEXT_HEADING } = await import("../page-text-merge");
const { readFigureText, figureRuns, forgetFigureText } = await import("./figure-text");
const { __resetNativeOcrForTests, calibrated } = await import("./ocr-native");
const { __resetOcrServiceForTests, restoreOcr } = await import("./ocr-service");

const PATH = "/report.pdf";
const BODY = "Body text above the figure, long enough to be the page's own words. Figure 2";
const load = (stamp = "s1") => {
  // Every PDF that opens has its place in the OCR service, whose queue reads figures.
  void restoreOcr(PATH, "fnv1a64:abc");
  docCache.set({
    path: PATH,
    name: "report.pdf",
    kind: "pdf",
    stamp,
    identity: "fnv1a64:abc",
    totalPages: 2,
    pages: [
      { page: 1, text: BODY, source: "native" },
      { page: 2, text: "", source: undefined },
    ],
    figures: [
      { page: 1, rect: { x: 72, y: 400, width: 216, height: 200 } },
      { page: 2, rect: { x: 0, y: 0, width: 612, height: 792 } },
    ],
  });
};

beforeEach(() => {
  disk.clear();
  calls.length = 0;
  docCache.clear();
  forgetFigureText(PATH);
  __resetNativeOcrForTests();
  __resetOcrServiceForTests();
});

describe("text inside figures (v31 A4)", () => {
  it("adds only the figure's own words to the page, and their runs", async () => {
    load();
    await readFigureText(PATH);
    const page1 = docCache.getPages(PATH)[0]!;
    expect(page1.text).toBe(`${BODY}\n\n${FIGURE_TEXT_HEADING}\nRevenue by region`);
    expect(page1.source).toBe("native");
    expect(figureRuns(PATH, 1).map((r) => r.text)).toEqual(["Revenue", "by", "region"]);
    // A scan (no words of its own) is the OCR service's, not read here.
    expect(calls.filter((c) => c.cmd === "ocr_native_page").map((c) => c.args.page)).toEqual([1]);
  });

  it("stores the engine's confidence on the same scale as a scan's (D3)", async () => {
    load();
    await readFigureText(PATH);
    await vi.waitFor(() => expect(disk.size).toBe(1));
    const stored = JSON.parse([...disk.values()][0]!) as { sections: Record<string, Array<{ c: number }>> };
    expect(Object.values(stored.sections)[0]![0]!.c).toBe(calibrated(95));
  });

  it("reads again what an earlier dedupe stored (Codex on #190)", async () => {
    disk.set("fnv1a64:abc", JSON.stringify({ v: 2, sections: { "figures-2": [{ p: 1, c: 80, ms: 1, t: "", w: [], b: [] }] } }));
    load();
    await readFigureText(PATH);
    expect(calls.some((c) => c.cmd === "ocr_native_page")).toBe(true);
  });

  it("reads a page once per file: the next open takes it from the store", async () => {
    load();
    await readFigureText(PATH);
    await vi.waitFor(() => expect(disk.size).toBe(1));
    forgetFigureText(PATH);
    docCache.clear();
    calls.length = 0;
    load();
    await readFigureText(PATH);
    expect(calls.some((c) => c.cmd === "ocr_native_page")).toBe(false);
    expect(docCache.getPages(PATH)[0]!.text).toContain("Revenue by region");
  });

  it("adds the text once, however often it is asked", async () => {
    load();
    await readFigureText(PATH);
    await readFigureText(PATH);
    expect(docCache.addFigureText(PATH, 1, "again")).toBe(false);
    expect(docCache.getPages(PATH)[0]!.text.split(FIGURE_TEXT_HEADING)).toHaveLength(2);
  });

  it("drops the old runs when a recompiled file has no figures", async () => {
    load();
    await readFigureText(PATH);
    expect(figureRuns(PATH, 1)).toHaveLength(3);
    docCache.set({ ...docCache.get(PATH)!, stamp: "s2", figures: [] });
    expect(figureRuns(PATH, 1)).toEqual([]);
    await readFigureText(PATH);
    // Not kept for a later snapshot that happens to share the old stamp either.
    docCache.set({ ...docCache.get(PATH)!, stamp: "s1" });
    expect(figureRuns(PATH, 1)).toEqual([]);
  });
});
