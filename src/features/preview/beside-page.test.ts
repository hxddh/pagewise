// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { besidePage, pagesInView } from "./beside-page";

describe("where an answer stands (58.0)", () => {
  it("takes the margin a wide window has, the page where it was", () => {
    expect(besidePage(1728, 920)).toEqual({ tight: false, natural: { width: 356 }, beside: { width: 356, shift: 0 } });
  });

  it("moves the page over where both margins together hold it, and never off the window's edge", () => {
    for (let canvas = 1312; canvas <= 1655; canvas++) {
      const { beside } = besidePage(canvas, 920);
      const side = (canvas - 920) / 2;
      expect(beside!.shift).toBeGreaterThan(0);
      expect(side - beside!.shift).toBeGreaterThanOrEqual(23);
      // The answer clears the page.
      expect(side + beside!.shift - beside!.width - 24).toBeGreaterThanOrEqual(24);
    }
  });

  it("lies over the page's corner in a window with room for neither", () => {
    expect(besidePage(1200, 920).beside).toBeNull();
    expect(besidePage(1000, 1400).beside).toBeNull();
    expect(besidePage(2600, 920).beside).toMatchObject({ width: 420, shift: 0 });
  });

  it("shrinks the button where its word would touch the page", () => {
    expect(besidePage(1200, 920).tight).toBe(false);
    expect(besidePage(1000, 952).tight).toBe(true);
  });
});

it("goes by the pages in view, not by the widest one of the file (59.0)", () => {
  const box = (node: object, at: Record<string, number>) => {
    for (const [key, value] of Object.entries(at)) Object.defineProperty(node, key, { value, configurable: true, writable: true });
  };
  const scroller = document.createElement("div");
  const column = scroller.appendChild(document.createElement("div"));
  box(scroller, { clientWidth: 1400, clientHeight: 800, scrollTop: 0 });
  box(column, { offsetWidth: 1352 });
  // A portrait page, a landscape sheet far below it, and a pair about the middle.
  for (const [offsetTop, offsetWidth, shift] of [[16, 920, 0], [2000, 1352, 0], [4000, 500, -258], [4000, 500, 258]] as const) {
    const page = column.appendChild(document.createElement("div"));
    page.className = "pdf-page-slot";
    box(page, { offsetTop, offsetWidth, offsetHeight: 900, offsetLeft: 676 + shift });
  }
  expect(pagesInView(scroller, column)).toBe(920);
  scroller.scrollTop = 1500;
  expect(pagesInView(scroller, column)).toBe(1352);
  scroller.scrollTop = 4100;
  expect(pagesInView(scroller, column)).toBe(1016);
  // Zoomed in past the window: nothing stands beside a page that is scrolled sideways.
  box(column, { offsetWidth: 1800 });
  scroller.scrollTop = 0;
  expect(pagesInView(scroller, column)).toBe(1800);
});
