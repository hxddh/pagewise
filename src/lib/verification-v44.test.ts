import { describe, expect, it } from "vitest";
import { extractCitations, extractMalformedCitations, hideOpenCitation } from "./citations";
import { quantities, unstatedQuantities as u } from "./quantities";

/**
 * v44 verification audit: each case below was a confirmed wrong verdict or
 * a dropped citation in v43, with the honest restatements that must still pass.
 */

describe("page citation spellings (v44 P2-1)", () => {
  const pages = (s: string) => extractCitations(s).map((c) => [c.pages, c.quote]);

  it("reads `page N`, `pp. N-M`, `pN-pM` and `第N页` as citations", () => {
    expect(pages('Revenue rose〔page 12 "the Company shall"〕.')).toEqual([[[12], "the Company shall"]]);
    expect(pages('〔Page 12: "q"〕')).toEqual([[[12], "q"]]);
    expect(pages('〔pages 3-4 "q"〕')).toEqual([[[3, 4], "q"]]);
    expect(pages('〔pp. 3-4 "q"〕')).toEqual([[[3, 4], "q"]]);
    expect(pages('〔pg. 7 "q"〕')).toEqual([[[7], "q"]]);
    expect(pages('〔p12-p13 "q"〕')).toEqual([[[12, 13], "q"]]);
    expect(pages('收入增长〔第12页 "公司应当"〕。')).toEqual([[[12], "公司应当"]]);
    expect(pages('〔第 3-4 页 "q"〕')).toEqual([[[3, 4], "q"]]);
    expect(pages("〔第3至4页 「q」〕")).toEqual([[[3, 4], "q"]]);
  });

  it("still leaves prose in brackets alone and still flags a range too wide", () => {
    expect(pages('〔pagination "q"〕')).toEqual([]);
    expect(extractMalformedCitations('〔pagination "q"〕')).toEqual([]);
    expect(pages("财税〔2024〕3号")).toEqual([]);
    expect(extractMalformedCitations('〔page 2-40 "q"〕')).toHaveLength(1);
    expect(extractMalformedCitations('〔第2-40页 "q"〕')).toHaveLength(1);
  });

  it("hides a half-streamed `第` or `page` marker", () => {
    expect(hideOpenCitation('Revenue rose〔第12')).toBe("Revenue rose");
    expect(hideOpenCitation('Revenue rose〔page 1')).toBe("Revenue rose");
  });
});

describe("a mismatch shows the figure as written (v44 P2-3)", () => {
  it("reports `$5bn`, not `$5`", () => {
    expect(u("Revenue was $5bn.", "Revenue was $5,000,000.").map((q) => q.text)).toEqual(["$5bn"]);
    expect(u("Revenue was €2.5bn.", "Revenue was €2,500,000.").map((q) => q.text)).toEqual(["€2.5bn"]);
    expect(u("The loan is USD 3mn.", "The loan is USD 3,000.").map((q) => q.text)).toEqual(["USD 3mn"]);
  });

  it("reads `bn` / `mn` / `mm` as scales, so the honest restatement passes", () => {
    expect(u("Revenue was $5bn.", "Revenue was $5 billion.")).toEqual([]);
    expect(u("Revenue was $5mm.", "Revenue was $5,000,000.")).toEqual([]);
    expect(u("Revenue was 4bn.", "Revenue was 4 billion.")).toEqual([]);
  });

  it("keeps millimetres as a length", () => {
    expect(quantities("The plate is 5mm thick.")[0]).toMatchObject({ text: "5", dimension: "length" });
    expect(u("The plate is 5mm thick.", "Plate thickness: 5 mm.")).toEqual([]);
    expect(u("The plate is 5mm thick.", "Plate thickness: 5 cm.")).toHaveLength(1);
  });
});
