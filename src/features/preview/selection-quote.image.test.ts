import { afterEach, describe, expect, it, vi } from "vitest";

const extractRegion = vi.hoisted(() => vi.fn(async () => ({ text: "", table: "| a | b |" })));
const flip = (x: number, y: number): [number, number] => [x, 200 - y];
const geometry = { viewportWidth: 200, viewportHeight: 200, toPdfPoint: flip, toViewportPoint: flip, view: [0, 0, 200, 200] };
vi.mock("../../lib/pdf", () => ({ extractRegion, getPageGeometry: vi.fn(async () => geometry) }));

const { docCache } = await import("../../lib/doc-cache");
const { selectionQuote } = await import("./selection-quote");

afterEach(() => docCache.clear());

describe("a selection on a standalone image (D5)", () => {
  it("quotes the OCR words selected, without asking the PDF extractor", async () => {
    docCache.set({ path: "/scan.png", name: "scan.png", kind: "image", totalPages: 1, pages: [{ page: 1, text: "Revenue fell", source: "ocr" }] });
    const box = { left: 0, top: 0, width: 200, height: 200 };
    expect(await selectionQuote("/scan.png", 1, "Revenue fell", { left: 10, top: 40, width: 96, height: 12 }, box)).toBe("Revenue fell");
    expect(extractRegion).not.toHaveBeenCalled();
  });
});
