import { describe, expect, it } from "vitest";
import {
  currentPageAtScroll,
  layoutPages,
  offsetForPage,
  PAGE_GAP,
  scrollShiftForRelayout,
  scrollShiftForScale,
  steppedPage,
  twoPageScale,
  visibleRange,
} from "./page-layout";

const A4 = { width: 600, height: 800 };
const sizes = (n: number, odd: Record<number, typeof A4> = {}) =>
  Array.from({ length: n }, (_, i) => odd[i + 1] ?? A4);

describe("two pages side by side (48.0)", () => {
  it("stands each pair level, a gap apart, and clears the taller of the two", () => {
    const l = layoutPages(sizes(5, { 2: { width: 600, height: 1000 } }), 5, 1, PAGE_GAP, true);
    expect(l.tops).toEqual([16, 16, 1032, 1032, 1848]);
    // Inner edges: the left page ends 8 left of the middle, the right one starts 8 right of it.
    expect(l.shifts[0]! + 300).toBe(-8);
    expect(l.shifts[1]! - 300).toBe(8);
    // A last page alone keeps the left place.
    expect(l.shifts[4]).toBe(l.shifts[0]);
    expect(l.total).toBe(1848 + 800 + 16);
  });

  it("leaves one column exactly as it was", () => {
    const l = layoutPages(sizes(3), 3, 1);
    expect(l.shifts).toEqual([0, 0, 0]);
    expect(l.tops).toEqual([16, 832, 1648]);
  });

  it("reads back the page it was sent to, left or right, at every page", () => {
    for (const n of [2, 3, 8, 9]) {
      const l = layoutPages(sizes(n, { 4: { width: 500, height: 300 } }), n, 1, PAGE_GAP, true);
      for (const h of [400, 832, 1200]) {
        for (let p = 1; p <= n; p++) {
          const top = Math.min(offsetForPage(l, p), Math.max(0, l.total - h));
          const lastRow = l.tops[p - 1]! + 1 > l.total - h;
          if (lastRow) continue; // the end of the column belongs to the last row
          expect(currentPageAtScroll(l, top, h, p)).toBe(p);
        }
      }
    }
  });

  it("names the row's page once the reader scrolls to another row", () => {
    const l = layoutPages(sizes(6), 6, 1, PAGE_GAP, true);
    expect(currentPageAtScroll(l, offsetForPage(l, 3), 832, 2)).toBe(3);
  });

  it("mounts both pages of every row on screen", () => {
    const l = layoutPages(sizes(8), 8, 1, PAGE_GAP, true);
    expect(visibleRange(l, offsetForPage(l, 3), 800, 0)).toEqual({ first: 3, last: 4 });
  });

  it("holds the left page when going in and out of it", () => {
    const one = layoutPages(sizes(8), 8, 1);
    const two = layoutPages(sizes(8), 8, 0.8, PAGE_GAP, true);
    const at = one.tops[4]! + 400;
    const inTwo = at + scrollShiftForScale(one, two, at);
    expect(inTwo).toBeCloseTo(two.tops[4]! + 320, 5);
    expect(inTwo + scrollShiftForScale(two, one, inTwo)).toBeCloseTo(at, 5);
  });

  it("leaves a pair on the page the reader is on, right or left", () => {
    const two = layoutPages(sizes(8), 8, 0.5, PAGE_GAP, true);
    const one = layoutPages(sizes(8), 8, 1);
    const at = offsetForPage(two, 4);
    for (const page of [3, 4]) {
      const top = at + scrollShiftForScale(two, one, at + PAGE_GAP, 0, page);
      expect(currentPageAtScroll(one, top, 832, page)).toBe(page);
      // At the scale the pair already had, it is the other correction that moves the page.
      const same = layoutPages(sizes(8), 8, 0.5);
      expect(at + scrollShiftForRelayout(two, same, at, 400, page)).toBe(offsetForPage(same, page));
    }
  });

  it("fits the pair whole, by whichever of width and height is short", () => {
    const pad = { left: 24, right: 24 };
    expect(twoPageScale(sizes(2), 1264, 5000, pad)).toBe(1);
    expect(twoPageScale(sizes(2), 5000, 432, pad)).toBe(0.5);
  });

  it("steps a pair at a time from either page of one", () => {
    expect([steppedPage(3, 1, true), steppedPage(4, 1, true)]).toEqual([5, 5]);
    expect([steppedPage(3, -1, true), steppedPage(4, -1, true)]).toEqual([1, 1]);
    expect(steppedPage(3, 1, false)).toBe(4);
  });
});
