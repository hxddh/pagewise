import { describe, expect, it } from "vitest";
import { extractCitations, extractMalformedCitations, hideOpenCitation } from "./citations";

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
