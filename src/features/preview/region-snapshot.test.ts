import { describe, expect, it, vi } from "vitest";
import { readRegion, regionSnapshot } from "./region-snapshot";

const engine: string[] = [];
vi.mock("../../lib/pdf", () => ({ extractRegion: vi.fn(async () => ({ text: "[Image: X4]", table: null })) }));
let source = "ocr";
let figureWords: Array<{ text: string; rect: { x: number; y: number; width: number; height: number } }> = [];
vi.mock("../../lib/finding-anchors", () => ({
  pageRuns: vi.fn(async () => ({ source, items: [{ text: "page words", rect: { x: 0, y: 0, width: 612, height: 792 } }] })),
}));
vi.mock("../../lib/ocr/figure-text", () => ({ figureRuns: () => figureWords }));
vi.mock("../../lib/doc-cache", () => ({
  // A figure at 72–288 pt across, 400–600 pt up.
  docCache: { get: () => ({ figures: [{ page: 2, rect: { x: 72, y: 400, width: 216, height: 200 } }] }) },
}));
vi.mock("../../lib/ocr/ocr-native", () => ({
  nativeOcrAvailable: async () => true,
  recognizeNativeRegion: vi.fn(async () => {
    engine.push("region");
    return "Region words";
  }),
}));
let enabled = true;
vi.mock("../../lib/ocr/ocr-service", () => ({
  ocrEnabled: () => enabled,
  // The one engine's queue: nothing reaches it but through here.
  onEngine: vi.fn(async (_path: string, read: () => Promise<string>, options?: { background?: boolean }) => {
    engine.push(options?.background ? "queued behind the sweep" : "queued ahead");
    return read();
  }),
}));

describe("readRegion on a scan (v31.1)", () => {
  it("reads the region on the OCR service's engine, ahead of its sweep", async () => {
    const geometry = { view: [0, 0, 612, 792] } as unknown as Parameters<typeof readRegion>[3];
    expect(await readRegion("/scan.pdf", 2, { x: 60, y: 40, width: 150, height: 40 }, geometry)).toBe("Region words");
    expect(engine).toEqual(["queued ahead", "region"]);
  });
});

describe("readRegion on a page with a text layer (D3)", () => {
  const flip = (x: number, y: number): [number, number] => [x, 792 - y];
  const geometry = { view: [0, 0, 612, 792], viewportWidth: 612, viewportHeight: 792, toPdfPoint: flip, toViewportPoint: flip } as Parameters<typeof readRegion>[3];
  // Top-left frame: 100–200 pt across, 250–300 pt down is 492–542 pt up, on the figure.
  const onFigure = { x: 100, y: 250, width: 100, height: 50 };
  it("takes the words already read inside a figure, without the engine", async () => {
    [source, engine.length] = ["native", 0];
    figureWords = [{ text: "Revenue", rect: { x: 110, y: 500, width: 40, height: 10 } }];
    expect(await readRegion("/report.pdf", 2, onFigure, geometry)).toBe("Revenue");
    expect(engine).toEqual([]);
  });
  it("reads the region on a figure with no stored words, and never a blank margin", async () => {
    [source, engine.length, figureWords] = ["native", 0, []];
    expect(await readRegion("/report.pdf", 2, onFigure, geometry)).toBe("Region words");
    engine.length = 0;
    expect(await readRegion("/report.pdf", 2, { x: 400, y: 20, width: 100, height: 40 }, geometry)).toBe("");
    expect(engine).toEqual([]);
  });
  it("leaves the engine alone when local OCR is off (Codex on #190)", async () => {
    [source, engine.length, figureWords, enabled] = ["native", 0, [], false];
    expect(await readRegion("/report.pdf", 2, onFigure, geometry)).toBe("");
    expect(engine).toEqual([]);
    enabled = true;
  });
});

describe("regionSnapshot", () => {
  it("keeps the words a region contains", () => {
    expect(regionSnapshot({ text: "  Total  revenue\n1,284 ", table: null })).toBe(
      "Total revenue 1,284",
    );
  });

  it("drops the extractor's image placeholder", () => {
    // Measured: a boxed figure on a scanned page comes back as "[Image: X4]".
    // Stored as-is the reader sees that in the sidebar as if it were the words
    // on the page.
    expect(regionSnapshot({ text: "[Image: X4]", table: null })).toBe("");
    expect(regionSnapshot({ text: "[Image: Im2]\n[Image: Im3]", table: null })).toBe("");
  });

  it("keeps the real words around a placeholder", () => {
    expect(regionSnapshot({ text: "Figure 3 [Image: Im2] shows growth", table: null })).toBe(
      "Figure 3 shows growth",
    );
  });

  it("prefers a table verbatim — reflowing it merges neighbouring numbers", () => {
    const table = "| Year | Revenue |\n|---|---|\n| 2024 | 16 |";
    expect(regionSnapshot({ text: "Year Revenue 2024 16", table })).toBe(table);
  });

  it("wraps reconstructed math regions in inline LaTeX delimiters", () => {
    expect(regionSnapshot({ text: "x 2 + y 2 = r 2", table: null, latex: "x^{2} + y^{2} = r^{2}" })).toBe(
      "$x^{2} + y^{2} = r^{2}$",
    );
  });

  it("treats a region with nothing readable as empty rather than inventing text", () => {
    expect(regionSnapshot({ text: "   ", table: null })).toBe("");
    expect(regionSnapshot({ text: "", table: "  " })).toBe("");
  });

  it("truncates a very large region", () => {
    const snapshot = regionSnapshot({ text: "x".repeat(5_000), table: null });
    expect(snapshot).toBe(`${"x".repeat(4_000)}…\n[Cut here: the first 4000 of 5000 characters selected.]`);
  });
});
