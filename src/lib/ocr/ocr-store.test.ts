import { describe, expect, it } from "vitest";
import { decodeOcrDoc, encodeOcrDoc, FIGURES_SECTION, NATIVE_SECTION } from "./ocr-store";

/** A `/Rotate` page's upright boxes survive the cache, or reading order breaks after a reload (v31). */
describe("OCR cache encoding", () => {
  const page = (layout: boolean) => ({
    page: 1,
    confidence: 90,
    ms: 10,
    text: "a b",
    items: [
      { text: "a", rect: { x: 100, y: 50, width: 10, height: 30 }, ...(layout ? { layout: { x: 50, y: -100, width: 30, height: 10 } } : {}) },
      { text: "b", rect: { x: 100, y: 90, width: 10, height: 30 }, ...(layout ? { layout: { x: 90, y: -100, width: 30, height: 10 } } : {}) },
    ],
  });

  it("keeps the upright boxes of a rotated page", () => {
    const [back] = decodeOcrDoc(encodeOcrDoc(NATIVE_SECTION, [page(true)]), NATIVE_SECTION);
    expect(back!.items.map((i) => i.layout)).toEqual(page(true).items.map((i) => i.layout));
  });

  it("writes none for an upright page, and reads old files without them", () => {
    const json = encodeOcrDoc(NATIVE_SECTION, [page(false)]);
    expect(json).not.toContain('"l"');
    expect(decodeOcrDoc(json, NATIVE_SECTION)[0]!.items.every((i) => i.layout === undefined)).toBe(true);
  });
});

describe("superseded cache sections (D4)", () => {
  it("are dropped when a live section is written", () => {
    const old = JSON.stringify({ v: 2, sections: { "chi_sim+eng": [], "native-2": [], figures: [], [NATIVE_SECTION]: [] } });
    const sections = Object.keys(JSON.parse(encodeOcrDoc(FIGURES_SECTION, [], old)).sections).sort();
    expect(sections).toEqual([FIGURES_SECTION, NATIVE_SECTION].sort());
  });
});
