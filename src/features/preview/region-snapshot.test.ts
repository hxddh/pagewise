import { describe, expect, it, vi } from "vitest";
import { readRegion, regionSnapshot } from "./region-snapshot";

const engine: string[] = [];
vi.mock("../../lib/pdf", () => ({ extractRegion: vi.fn(async () => ({ text: "[Image: X4]", table: null })) }));
vi.mock("../../lib/finding-anchors", () => ({
  pageRuns: vi.fn(async () => ({ source: "ocr", items: [{ text: "page words", rect: { x: 0, y: 0, width: 612, height: 792 } }] })),
}));
vi.mock("../../lib/ocr/ocr-native", () => ({
  nativeOcrAvailable: async () => true,
  recognizeNativeRegion: vi.fn(async () => {
    engine.push("region");
    return "Region words";
  }),
}));
vi.mock("../../lib/ocr/ocr-service", () => ({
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
    const snapshot = regionSnapshot({ text: "x".repeat(900), table: null });
    expect(snapshot).toHaveLength(501);
    expect(snapshot.endsWith("…")).toBe(true);
  });
});
