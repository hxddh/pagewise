import { describe, expect, it } from "vitest";
import { selectionText, type PageSelectionSlice } from "./useAskSelection";

const box = { left: 0, top: 0, width: 1, height: 1 };
const slice = (page: number, text?: string): PageSelectionSlice => ({ page, pageBox: box, rects: [], text });

describe("selectionText (v31.2)", () => {
  it("puts a space between the parts of a selection across a page break", () => {
    expect(selectionText("on page 1.1Section 2", [slice(1, "on page 1."), slice(2, "1 Section 2")])).toBe("on page 1. 1 Section 2");
  });
  it("keeps the selection's own text on one page, or when a page has no part", () => {
    expect(selectionText("Section 1", [slice(1, "Section 1")])).toBe("Section 1");
    expect(selectionText("abc", [slice(1, "abc"), slice(2)])).toBe("abc");
  });
});
