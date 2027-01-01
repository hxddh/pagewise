// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lettersBox, noteSpans, runBox, type PlacedItem } from "./letter-places";
import * as pdf from "./pdf";
import { quotedParts } from "./quote-rect";

/** "ab cd" set 100 wide at (100, 50), nearly all of it the space: a word ends at 20, the next begins at 80. */
const wide = (over: Partial<PlacedItem> = {}): PlacedItem => ({
  str: "ab cd", dir: "ltr", transform: [10, 0, 0, 10, 100, 50], width: 100, height: 10, fontName: "f", hasEOL: false, at: [0, 1000, 2000, 8000, 9000, 10000], ...over,
});
const content = (item: PlacedItem, vertical = false) => ({ items: [item], styles: { f: { ascent: 1, descent: 0, vertical, fontFamily: "serif" } }, lang: null });
/** A page 400 by 200 points, shown turned by `rotation`, two pixels to the point, its corner at (1000, 500). */
function laid(item: PlacedItem, rotation = 0, vertical = false) {
  const turned = rotation % 180 !== 0;
  const [width, height] = turned ? [400, 800] : [800, 400];
  const to = ({ 0: (x: number, y: number) => [2 * x, 400 - 2 * y], 90: (x: number, y: number) => [2 * y, 2 * x], 180: (x: number, y: number) => [800 - 2 * x, 2 * y], 270: (x: number, y: number) => [400 - 2 * y, 800 - 2 * x] } as Record<number, (x: number, y: number) => number[]>)[rotation]!;
  document.body.innerHTML = '<div class="pdf-text-layer"><span></span></div>';
  const span = document.querySelector("span")!;
  span.textContent = item.str;
  document.querySelector(".pdf-text-layer")!.getBoundingClientRect = () => new DOMRect(1000, 500, width, height);
  noteSpans([span], content(item, vertical), { width, height, rotation, convertToViewportPoint: to } as never);
  return (from: number, end: number) => {
    const range = document.createRange();
    range.setStart(span.firstChild!, from);
    range.setEnd(span.firstChild!, end);
    const r = lettersBox(range);
    return r && [r.left, r.top, r.width, r.height].map(Math.round);
  };
}

beforeEach(() => {
  // What the browser says of any part of it: only how thick the line is, is taken from this.
  Range.prototype.getBoundingClientRect = () => new DOMRect(7, 9, 13, 21);
});
afterEach(() => {
  delete (Range.prototype as Partial<Range>).getBoundingClientRect;
  vi.restoreAllMocks();
});

describe("a word is boxed from its first letter to its last (60.0)", () => {
  it("in a line with one wide space, whichever way the page is turned", () => {
    expect([laid(wide())(0, 2), laid(wide())(3, 5)]).toEqual([[1200, 9, 40, 21], [1360, 9, 40, 21]]);
    expect(laid(wide(), 90)(3, 5)).toEqual([7, 860, 13, 40]);
    expect(laid(wide(), 180)(3, 5)).toEqual([1400, 9, 40, 21]);
    expect(laid(wide(), 270)(3, 5)).toEqual([7, 900, 13, 40]);
  });

  it("the blank between two selected words with them", () => {
    expect(laid(wide())(1, 4)).toEqual([1220, 9, 160, 21]);
  });

  it("on a line run up the page, and one set downwards", () => {
    expect(laid(wide({ transform: [0, 10, -10, 0, 100, 50] }))(3, 5)).toEqual([7, 600, 13, 40]);
    expect(laid(wide({ transform: [10, 0, 0, 10, 100, 150], width: 10, height: 100 }), 0, true)(3, 5)).toEqual([7, 760, 13, 40]);
  });

  it("from the right in Hebrew", () => {
    expect(laid(wide({ dir: "rtl", at: [10000, 9000, 8000, 2000, 1000, 0] }))(0, 2)).toEqual([1360, 9, 40, 21]);
  });

  it("and as the browser has it where the places are not known, the run is aslant, or its text is another", () => {
    expect(laid(wide({ at: undefined }))(0, 2)).toBeNull();
    expect(laid(wide({ transform: [7, 7, -7, 7, 100, 50] }))(0, 2)).toBeNull();
    const box = laid(wide());
    document.querySelector("span")!.textContent = "other";
    expect(box(0, 2)).toBeNull();
  });
});

it("letters slanted to an italic do not make their line longer", () => {
  expect(runBox(wide({ transform: [10, 0, 2.5, 10, 100, 50] }), false, 0.8, 1).rect).toMatchObject({ x: 180, width: 20 });
});

it("what is exported lies on the letters too, and by estimate only where they are not found", async () => {
  vi.spyOn(pdf, "getPageGeometry").mockRejectedValue(new Error("none"));
  const read = vi.spyOn(pdf, "pageTextContent").mockResolvedValue(content(wide()));
  const rect = { x: 100, y: 48, width: 100, height: 12, part: { text: "ab cd", from: 3, to: 5 } };
  expect(await quotedParts("/a.pdf", 1, [rect])).toEqual([{ x: 180, y: 48, width: 20, height: 12 }]);
  const estimate = await quotedParts("/a.pdf", 1, [rect], false);
  expect(estimate[0]!.x).toBeLessThan(170);
  read.mockResolvedValue(content(wide({ str: "xy zz" })));
  expect(await quotedParts("/a.pdf", 1, [rect])).toEqual(estimate);
});
