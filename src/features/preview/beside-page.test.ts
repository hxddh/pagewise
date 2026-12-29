import { describe, expect, it } from "vitest";
import { besidePage } from "./beside-page";

describe("where an answer stands (58.0)", () => {
  it("takes the margin a wide window has, the page where it was", () => {
    expect(besidePage(1728, 920)).toEqual({ tight: false, natural: { width: 356 }, beside: { width: 356, shift: 0, notes: false } });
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

  it("lies over the page's corner in a window with room for neither, and leaves the notes theirs in a very wide one", () => {
    expect(besidePage(1200, 920).beside).toBeNull();
    expect(besidePage(1000, 1400).beside).toBeNull();
    expect(besidePage(2600, 920).beside).toMatchObject({ width: 420, shift: 0, notes: true });
  });

  it("shrinks the button where its word would touch the page", () => {
    expect(besidePage(1200, 920).tight).toBe(false);
    expect(besidePage(1000, 952).tight).toBe(true);
  });
});
