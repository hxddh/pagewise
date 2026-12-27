/** Copy and Copy with citation take a table or a formula whole; the composer's quote stays capped (47.0). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const pdf = vi.hoisted(() => ({ regions: [] as Array<{ text: string; table: string | null; latex?: string | null }> }));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 600,
    viewportHeight: 800,
    toPdfPoint: (x: number, y: number) => [x, 800 - y],
    toViewportPoint: (x: number, y: number) => [x, 800 - y],
    view: [0, 0, 600, 800],
  }),
  extractRegion: vi.fn(async () => pdf.regions.shift() ?? { text: "", table: null, latex: null }),
}));

import { MAX_QUOTE, splitCut } from "../../lib/quote-cut";
import { selectionCopyText, selectionQuote } from "./selection-quote";

const box = { left: 0, top: 0, width: 600, height: 800 };
const sel = { left: 60, top: 80, width: 400, height: 300 };

/** A Markdown table well past the composer's cap. */
const TABLE = [
  "| Segment | 2023 | 2024 |",
  "| --- | --- | --- |",
  ...Array.from({ length: 200 }, (_, i) => `| Region ${i + 1} | ${1000 + i} | ${1100 + i} |`),
].join("\n");

beforeEach(() => {
  pdf.regions = [];
});

describe("copying a selection (47.0)", () => {
  it("copies a table whole, as a table", async () => {
    expect(TABLE.length).toBeGreaterThan(MAX_QUOTE);
    pdf.regions = [{ text: "Segment 2023 2024 …", table: TABLE }];
    const copied = await selectionCopyText("/p.pdf", 1, "Segment 2023 2024 Region 1 10001100", sel, box);
    expect(copied).toEqual({ text: TABLE, structured: "table" });
  });

  it("still caps the composer's quote of the same table", async () => {
    pdf.regions = [{ text: "", table: TABLE }];
    const quote = await selectionQuote("/p.pdf", 1, "dom", sel, box);
    const { text, cut } = splitCut(quote);
    expect(text.length).toBeLessThanOrEqual(MAX_QUOTE + 1);
    expect(text.length).toBeGreaterThan(MAX_QUOTE - 100);
    // Between two rows, not through one, and it says so (55.0).
    expect(text).toMatch(/\|…$/);
    expect(cut).toEqual({ shown: text.length - 1, total: TABLE.length });
  });

  it("copies a formula as LaTeX, and prose as the words selected, uncut", async () => {
    pdf.regions = [{ text: "E = mc2", table: null, latex: "E = mc^2" }];
    expect(await selectionCopyText("/p.pdf", 1, "E = mc2", sel, box)).toEqual({ text: "$E = mc^2$", structured: "latex" });
    const prose = "word ".repeat(200).trim();
    pdf.regions = [{ text: prose, table: null, latex: null }];
    expect(await selectionCopyText("/p.pdf", 1, prose, sel, box)).toEqual({ text: prose, structured: null });
  });

  it("joins the tables of a selection across pages, keeping the plain pages' own words", async () => {
    pdf.regions = [{ text: "", table: TABLE }, { text: "Notes follow.", table: null, latex: null }];
    const slice = (page: number, text: string) => ({ page, text, rects: [sel], pageBox: box });
    const copied = await selectionCopyText("/p.pdf", 1, "dom", sel, box, [slice(1, "dom 1"), slice(2, "Notes follow.")] as never);
    expect(copied.structured).toBe("table");
    expect(copied.text).toBe(`${TABLE}\n\nNotes follow.`);
  });
});
