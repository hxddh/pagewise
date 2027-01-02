import { describe, expect, it } from "vitest";
import {
  frameAround,
  scrollLeftForBox,
  FIT_WIDTH_MAX_PAGE_WIDTH,
  FRAME_PADDING,
  MARGIN_COLUMN_WIDTH,
  fitPageScale,
  fitWidthScale,
  wideFit,
  marginStripWidth,
  layoutPages,
  offsetForPage,
  offsetForPageRect,
  pageAtScroll,
  pageRoom,
  contentWidth,
  twoPageScale,
  PAGE_GAP,
  readingPoint,
  scrollShiftForRelayout,
  scrollShiftForScale,
  sheetRange,
  visibleRange,
  type PageSize,
} from "./page-layout";

const A4: PageSize = { width: 600, height: 800 };

function uniform(count: number, size: PageSize = A4) {
  return Array.from({ length: count }, () => size);
}

describe("layoutPages", () => {
  it("stacks pages with a gap above each one", () => {
    const l = layoutPages(uniform(3), 3, 1, 10);
    expect(l.tops).toEqual([10, 820, 1630]);
    expect(l.heights).toEqual([800, 800, 800]);
    expect(l.total).toBe(2440);
  });

  it("scales heights and widths together", () => {
    const l = layoutPages(uniform(2), 2, 0.5, 0);
    expect(l.heights).toEqual([400, 400]);
    expect(l.widths).toEqual([300, 300]);
  });

  it("stands an unmeasured page in at the first known size", () => {
    // Pages are measured lazily; a column that reflows under the reader as
    // measurements land is worse than one that is briefly approximate.
    const sizes = [A4, undefined, { width: 600, height: 400 }];
    const l = layoutPages(sizes, 3, 1, 0);
    expect(l.heights).toEqual([800, 800, 400]);
  });

  it("falls back to Letter when nothing has been measured yet", () => {
    const l = layoutPages([], 2, 1, 0);
    expect(l.heights).toEqual([792, 792]);
  });

  it("never gives a page zero height", () => {
    const l = layoutPages([{ width: 1, height: 1 }], 1, 0.0001, 0);
    expect(l.heights[0]).toBeGreaterThan(0);
  });
});

describe("pageAtScroll", () => {
  const layout = layoutPages(uniform(4), 4, 1, 10);

  it("is page 1 at the top", () => {
    expect(pageAtScroll(layout, 0, 600)).toBe(1);
  });

  it("takes the page covering the most of the viewport, not the topmost", () => {
    // Page 1's last 50px are on screen; page 2 covers the other 550.
    expect(pageAtScroll(layout, 760, 600)).toBe(2);
  });

  it("still reports the tall page while only its tail is showing", () => {
    // 40px of page 2 left, nothing else yet — page 2 it is.
    const tall = layoutPages([A4, { width: 600, height: 4000 }, A4], 3, 1, 10);
    expect(pageAtScroll(tall, 4770, 60)).toBe(2);
  });

  it("clamps to the last page past the end", () => {
    expect(pageAtScroll(layout, 99_999, 600)).toBe(4);
  });

  it("says page 1 for an empty layout rather than 0", () => {
    expect(pageAtScroll(layoutPages([], 0, 1), 0, 600)).toBe(1);
  });

  it("takes a page it can see the whole of over a taller neighbour", () => {
    // The defect this rule exists for. A page shorter than the viewport is
    // covered by more of its neighbour at EVERY scroll position there is, so
    // under max-overlap alone it could never be current at all.
    const short = layoutPages([A4, { width: 600, height: 200 }, A4], 3, 1, 10);
    // Viewport [810, 1410]: page 2 sits alone and complete at [820, 1020];
    // page 3 takes [1030, 1410] — 380px against page 2's 200.
    expect(pageAtScroll(short, 810, 600)).toBe(2);
  });

  it("is the last page at the end of the column, even when that page is short", () => {
    // There is no scroll left to bring it forward, so without this it could
    // never take its turn: the reader stares at the final page and the toolbar,
    // the thumbnails and the assistant all say the one before it.
    const l = layoutPages([A4, A4, { width: 600, height: 150 }], 3, 1, 10);
    expect(pageAtScroll(l, l.total - 600, 600)).toBe(3);
  });

  it("does not open a one-screen document on its last page", () => {
    // A document that fits entirely on screen is at its end from the moment it
    // opens; the end-of-column rule must not fire there.
    const l = layoutPages([{ width: 600, height: 200 }, { width: 600, height: 200 }], 2, 1, 10);
    expect(pageAtScroll(l, 0, 900)).toBe(1);
  });

  it("never skips a page while the reader scrolls from top to bottom", () => {
    // Measured in the browser before it was written down: on a ten-page
    // document with one half-height page, the toolbar counted
    // 1 2 3 4 5 7 8 9 10 — page 6 did not exist as somewhere you could be.
    const sizes: PageSize[] = [
      { width: 600, height: 800 },
      { width: 600, height: 300 },
      { width: 600, height: 800 },
      { width: 1000, height: 600 },
      { width: 600, height: 800 },
      { width: 600, height: 250 },
      { width: 600, height: 800 },
      { width: 600, height: 800 },
      { width: 600, height: 1200 },
      { width: 600, height: 260 },
    ];
    const l = layoutPages(sizes, sizes.length, 1, PAGE_GAP);
    const viewport = 860;
    const seen: number[] = [];
    for (let top = 0; top <= l.total - viewport; top += 20) {
      const page = pageAtScroll(l, top, viewport);
      if (seen[seen.length - 1] !== page) seen.push(page);
    }
    for (let page = 1; page <= sizes.length; page += 1) {
      expect(seen, `page ${page} must be somewhere the reader can be`).toContain(page);
    }
    // And it must never run backwards while the reader only scrolls forward.
    expect(seen, "the page number must not go back up").toEqual([...seen].sort((a, b) => a - b));
  });
});

describe("visibleRange", () => {
  const layout = layoutPages(uniform(10), 10, 1, 10);

  it("covers the pages on screen plus one either side", () => {
    // Viewport spans pages 2 and 3.
    const r = visibleRange(layout, 900, 800, 1);
    expect(r.first).toBe(1);
    expect(r.last).toBe(4);
  });

  it("does not run past either end of the document", () => {
    expect(visibleRange(layout, 0, 600, 2).first).toBe(1);
    expect(visibleRange(layout, layout.total, 600, 2).last).toBe(10);
  });

  it("keeps a page mounted when scrolled beyond the column", () => {
    // Blanking the view is worse than rendering a page nobody can see.
    const r = visibleRange(layout, 99_999, 600, 0);
    expect(r.last).toBeGreaterThanOrEqual(r.first);
  });

  it("mounts nothing for a document with no pages", () => {
    const r = visibleRange(layoutPages([], 0, 1), 0, 600);
    expect(r.last).toBeLessThan(r.first);
  });
});

describe("offsetForPage", () => {
  const layout = layoutPages(uniform(5), 5, 1, PAGE_GAP);

  it("round-trips with pageAtScroll", () => {
    for (const page of [1, 2, 3, 4, 5]) {
      expect(pageAtScroll(layout, offsetForPage(layout, page), 800)).toBe(page);
    }
  });

  it("round-trips on pages that are not all the same height", () => {
    // The round-trip above was written for the invariant and then only ever
    // run on pages of one height — the one shape where it cannot fail. Real
    // documents have a short chapter divider, a landscape plate, a half page
    // at the end of a section, and there navigating to a page and reading the
    // page number back disagreed: the toolbar said 6 and the screen was
    // page 7.
    const sizes: PageSize[] = [
      { width: 600, height: 800 },
      { width: 600, height: 300 },
      { width: 600, height: 2000 },
      { width: 1000, height: 600 },
      { width: 600, height: 150 },
      { width: 600, height: 800 },
    ];
    const varied = layoutPages(sizes, sizes.length, 1, PAGE_GAP);
    for (let page = 1; page <= sizes.length; page += 1) {
      expect(
        pageAtScroll(varied, offsetForPage(varied, page), 860),
        `navigating to page ${page} must read back as page ${page}`,
      ).toBe(page);
    }
  });

  it("puts page 1 at the very top", () => {
    expect(offsetForPage(layout, 1)).toBe(0);
  });

  it("clamps a page number outside the document", () => {
    expect(offsetForPage(layout, 0)).toBe(0);
    expect(offsetForPage(layout, 99)).toBe(offsetForPage(layout, 5));
  });
});

describe("fitWidthScale", () => {
  it("fits page 1, so a landscape page met later does not rezoom the document (39.0)", () => {
    const sizes = [A4, { width: 800, height: 600 }, A4];
    expect(fitWidthScale(sizes, 620, { left: 10, right: 10 })).toBeCloseTo(1);
  });

  it("fits the widest page when the parse measured every page up front", () => {
    const sizes = [A4, { width: 800, height: 600 }, A4];
    expect(fitWidthScale(sizes, 820, { left: 10, right: 10 }, true)).toBeCloseTo(1);
  });

  it("stands in the first known page until page 1 is measured", () => {
    expect(fitWidthScale([undefined, A4], 620, { left: 10, right: 10 })).toBeCloseTo(1);
  });

  it("returns 1 when nothing is known", () => {
    expect(fitWidthScale([], 800, { left: 10, right: 10 })).toBe(1);
  });

  it("caps the page at a book-like measure on a wide window — what Comfortable was", () => {
    const sizes = [A4];
    expect(fitWidthScale(sizes, 1600, { left: 24, right: 24 }) * A4.width).toBeCloseTo(FIT_WIDTH_MAX_PAGE_WIDTH);
    expect(fitWidthScale(sizes, 700, { left: 24, right: 24 }) * A4.width).toBeCloseTo(700 - 48);
  });
});

describe("landscape pages fitted to the width (57.0)", () => {
  const SLIDE = { width: 960, height: 540 };
  const pad = { left: 24, right: 24 };
  /** Every page's width at fit-width, laid out as `PageScroller` does. */
  const widths = (sizes: Array<{ width: number; height: number }>, w: number, h: number) =>
    layoutPages(sizes, sizes.length, fitWidthScale(sizes, w, pad, false, h), PAGE_GAP, false, pageRoom("fit-width", w), wideFit(sizes[0], h)).widths;

  it("are never smaller than Fit page draws them, nor wider than the room", () => {
    for (const [w, h] of [[1920, 1032], [1200, 752], [900, 652], [700, 1300], [2560, 1392]] as const)
      for (const size of [SLIDE, { width: 842, height: 595 }, { width: 720, height: 540 }])
        for (const doc of [[size, size], [A4, size], [SLIDE, size, A4]]) {
          const i = doc.indexOf(size);
          const drawn = widths(doc, w, h)[i]!;
          expect(drawn).toBeGreaterThanOrEqual(Math.floor(size.width * fitPageScale(doc, w, h, pad, i + 1)));
          expect(drawn).toBeLessThanOrEqual(w - 48);
        }
    // 16:9 in a full-screen window: 1000 px high.
    expect(widths([SLIDE], 1920, 1032)[0]).toBe(1778);
  });

  it("leave a portrait page its measure, before or after them", () => {
    expect(widths([A4, SLIDE], 1920, 1032)[0]).toBe(920);
    expect(widths([SLIDE, A4], 1920, 1032)[1]).toBe(920);
    expect(widths([A4], 1920, 2100)[0]).toBe(920);
  });

  it("keep their book-like measure where the window is too low for it", () => {
    expect(widths([SLIDE], 1920, 400)[0]).toBe(920);
  });
});

describe("marginStripWidth (52.0): the page never gives way to its notes", () => {
  it("cards take the room beside the centred page, up to their full width", () => {
    expect(marginStripWidth(1440, 920, true)).toBe(MARGIN_COLUMN_WIDTH);
    expect(marginStripWidth(1280, 920, true)).toBe(180);
    expect(marginStripWidth(1200, 920, true)).toBe(140);
  });

  it("without that room, or without cards, the notes are dots", () => {
    expect(marginStripWidth(1100, 920, true)).toBe(FRAME_PADDING);
    expect(marginStripWidth(1440, 920, false)).toBe(FRAME_PADDING);
  });

  it("a page fitted whole leaves room in a small window", () => {
    expect(marginStripWidth(900, 500, true)).toBe(200);
  });
});

describe("scrollShiftForRelayout", () => {
  const short: PageSize = { width: 600, height: 400 };
  const tall: PageSize = { width: 600, height: 1200 };

  /** Ten pages standing in at page 1's height, as an unvisited stretch does. */
  const guessed = layoutPages([short], 10, 1, PAGE_GAP);

  it("moves the scroll by exactly what the page under the reader moved", () => {
    const sizes = [short, tall, tall, ...Array(7).fill(short)];
    const real = layoutPages(sizes, 10, 1, PAGE_GAP);
    // Reading page 5. Pages 2 and 3 turned out to be 800px taller than guessed.
    const scrollTop = offsetForPage(guessed, 5) + 100;
    const shift = scrollShiftForRelayout(guessed, real, scrollTop, 600);
    expect(shift).toBe(real.tops[4]! - guessed.tops[4]!);
    // Which is exactly what keeps page 5 — and the position within it — still.
    expect(pageAtScroll(real, scrollTop + shift, 600)).toBe(5);
    expect(scrollTop + shift - real.tops[4]!).toBe(scrollTop - guessed.tops[4]!);
  });

  it("does nothing when the column did not move", () => {
    const same = layoutPages([short], 10, 1, PAGE_GAP);
    expect(scrollShiftForRelayout(guessed, same, 900, 600)).toBe(0);
    expect(scrollShiftForRelayout(guessed, guessed, 900, 600)).toBe(0);
  });

  it("never scrolls above the top of the document", () => {
    // A page that turns out SHORTER than guessed shifts everything up; near the
    // top of the document that shift can exceed the scroll that exists.
    const real = layoutPages([tall, short, short], 3, 1, PAGE_GAP);
    const from = layoutPages([tall], 3, 1, PAGE_GAP);
    const shift = scrollShiftForRelayout(from, real, 50, 600);
    expect(50 + shift).toBeGreaterThanOrEqual(0);
  });

  it("holds its peace when the two layouts are not comparable", () => {
    // A different document, or one whose page count changed: there is no "same
    // place" to hold, and guessing one would throw the reader somewhere random.
    expect(scrollShiftForRelayout(guessed, layoutPages([short], 4, 1, PAGE_GAP), 900, 600)).toBe(0);
    expect(scrollShiftForRelayout(layoutPages([], 0, 1), layoutPages([], 0, 1), 0, 600)).toBe(0);
  });
});

/**
 * Holding the reader's place when the column's scale changes (20.0).
 *
 * The margin column opening narrows the page, so fit-width zooms out; a
 * landscape page measured mid-document does the same to every page at once;
 * ⌘+ and ⌘- are the reader asking for it. Until 20.0 the scroller excluded
 * scale changes from its anchoring and the page-sync effect jumped to the
 * page's top — the reader lost the paragraph they were in. The correction is
 * by ratio, so the same text stays under the same point of the viewport.
 */
describe("scrollShiftForScale", () => {
  const sizes = Array.from({ length: 10 }, () => A4);
  const before = layoutPages(sizes, 10, 1, PAGE_GAP);
  // The column opening: the page narrows by ~20%, so every page grows by it.
  const after = layoutPages(sizes, 10, 1.2, PAGE_GAP);

  it("keeps the same page and the same fraction of the way down it", () => {
    const scrollTop = before.tops[4]! + before.heights[4]! * 0.5;
    const shift = scrollShiftForScale(before, after, scrollTop);
    const landed = scrollTop + shift;
    expect(landed).toBeGreaterThanOrEqual(after.tops[4]!);
    expect(landed).toBeLessThan(after.tops[4]! + after.heights[4]!);
    // Halfway down page 5 before, halfway down page 5 after.
    expect((landed - after.tops[4]!) / after.heights[4]!).toBeCloseTo(0.5, 2);
  });

  it("does not drift the text more than a line", () => {
    // The same place in the page means the text under the viewport top is the
    // same text. Rounding the layout to whole pixels is the whole error.
    for (const ratio of [0, 0.25, 0.5, 0.75]) {
      const scrollTop = before.tops[6]! + before.heights[6]! * ratio;
      const landed = scrollTop + scrollShiftForScale(before, after, scrollTop);
      expect(Math.abs(landed - (after.tops[6]! + after.heights[6]! * ratio))).toBeLessThan(24);
    }
  });

  it("never scrolls above the top of the document", () => {
    // Shrinking (⌘-) near the top can demand a shift past the document's edge.
    const smaller = layoutPages(sizes, 10, 0.5, PAGE_GAP);
    const shift = scrollShiftForScale(before, smaller, 30);
    expect(30 + shift).toBeGreaterThanOrEqual(0);
  });

  it("holds its peace when the two layouts are not comparable", () => {
    expect(scrollShiftForScale(before, layoutPages(sizes, 4, 1.2, PAGE_GAP), 900)).toBe(0);
    expect(scrollShiftForScale(before, before, 900)).toBe(0);
  });
});

describe("fitPageScale and offsetForPageRect", () => {
  it("fits the whole page within both width and height", () => {
    const sizes = [A4];
    const scale = fitPageScale(sizes, 1400, 640, { left: 24, right: 24 }, 1, 16);
    expect(scale).toBeCloseTo((640 - 32) / A4.height, 4);
  });

  it("scrolls to off-screen sub-page rects and leaves comfortable ones put", () => {
    const l = layoutPages([A4, A4], 2, 2, 16); // each page is 1600px tall
    // Already inside comfort band on page 1: returns null.
    expect(offsetForPageRect(l, 1, 0.2, 0.04, 800, 100)).toBeNull();
    // Bottom of page 1 (y ~ 1456) while scrollTop = 0: scrolls down to reveal it.
    const scrolled = offsetForPageRect(l, 1, 0.9, 0.04, 800, 0);
    expect(scrolled).not.toBeNull();
    expect(scrolled!).toBeGreaterThan(800);
  });
});

describe("bringing a box into view across the page (48.0)", () => {
  it("leaves the scroll alone when the box shows, and centres one that does not", () => {
    expect(scrollLeftForBox(100, 200, 800, 0)).toBeNull();
    expect(scrollLeftForBox(984, 220, 800, 0)).toBe(694);
    expect(scrollLeftForBox(300, 1200, 800, 900)).toBe(276);
  });

  it("frames all of a quote's lines", () => {
    expect(frameAround([])).toBeNull();
    const f = frameAround([{ left: 0.5, top: 0.1, width: 0.4, height: 0.02 }, { left: 0.1, top: 0.12, width: 0.3, height: 0.02 }])!;
    expect([f.leftFraction, f.topFraction]).toEqual([0.1, 0.1]);
    expect(f.widthFraction).toBeCloseTo(0.8);
    expect(f.heightFraction).toBeCloseTo(0.04);
  });
});

describe("the line a reader reads at (55.0)", () => {
  it("is a third down the view, on the page that is there and not the one named", () => {
    const l = layoutPages(uniform(3), 3, 1, 10);
    expect(readingPoint(l, 10, 1000, 1)).toEqual({ page: 1, fraction: 308 / 800 });
    // The next page fills more of the view and has the number; the line is still on this one.
    expect(readingPoint(l, 500, 1000, 2)).toEqual({ page: 1, fraction: 798 / 800 });
    expect(readingPoint(l, 520, 1000, 2)).toEqual({ page: 2, fraction: 8 / 800 });
    expect(readingPoint(l, 0, 0, 1)).toEqual({ page: 1, fraction: 0 });
  });

  it("of two pages side by side is on the one named, and has passed both of a row above", () => {
    const l = layoutPages(uniform(4), 4, 1, 10, true);
    expect([1, 2].map((named) => readingPoint(l, 10, 800, named).page)).toEqual([1, 2]);
    expect(readingPoint(l, 400, 800, 3).page).toBe(2);
    expect(readingPoint(l, 700, 800, 4).page).toBe(4);
  });
});

describe("a wide page among facing pages (56.0)", () => {
  it("is drawn smaller, so the pair is whole in the window", () => {
    const sizes = [...uniform(20), { width: 1000, height: 700 }, A4];
    const layout = layoutPages(sizes, 22, twoPageScale(sizes, 1280, 760), PAGE_GAP, true, pageRoom("two-page", 1280));
    expect(contentWidth(layout, 1280)).toBe(1280);
    expect(layout.scales[20]).toBeLessThan(layout.scales[21]!);
    expect(layout.scales[21]).toBe(layout.scales[0]);
  });

  it("has no such bound at a zoom the reader chose", () => {
    expect(pageRoom(1.5, 1280)).toBe(Infinity);
    expect(pageRoom("fit-page", 1280)).toBe(Infinity);
    expect(pageRoom("fit-width", 1280)).toBe(1280 - 2 * FRAME_PADDING);
  });
});

describe("the sheets of paper around the pages drawn (61.0)", () => {
  it("go past them both ways, stay in the document, and are the same for a few pages of scrolling", () => {
    expect(sheetRange({ first: 1, last: 3 }, 10)).toEqual({ first: 1, last: 10 });
    const around = sheetRange({ first: 101, last: 103 }, 400);
    expect([around.first <= 85, around.last >= 119]).toEqual([true, true]);
    expect(sheetRange({ first: 102, last: 104 }, 400)).toEqual(around);
  });
});
