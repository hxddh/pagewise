import { describe, expect, it } from "vitest";
import { clearSpot, type SpotBox } from "./clear-spot";

const box = (left: number, top: number, width: number, height: number): SpotBox => ({ left, top, right: left + width, bottom: top + height });
const CARD = { width: 340, height: 310 };
const VIEW = { width: 1000, height: 800 };
/** A mark's dot in the margin of a page that fills the window. */
const DOT = box(966, 66, 6, 6);

describe("a note's card and the words it is about (56.0)", () => {
  it("stays where it is while it covers none of them", () => {
    expect(clearSpot(DOT, CARD, VIEW, [box(155, 300, 300, 20)])).toBeNull();
    expect(clearSpot(DOT, CARD, VIEW, [])).toBeNull();
  });

  it("goes under them when it would lie over them, as far across as it was", () => {
    const lines = [box(212, 300, 500, 20), box(155, 326, 600, 20), box(155, 352, 250, 20)];
    expect(clearSpot(DOT, CARD, VIEW, lines)).toEqual({ side: "bottom", along: 972 - 340 });
  });

  it("goes above them where there is no room below", () => {
    expect(clearSpot(box(966, 400, 6, 6), CARD, VIEW, [box(155, 460, 600, 200)])).toEqual({ side: "top", along: 632 });
  });

  it("goes beside words too tall for either", () => {
    expect(clearSpot(box(560, 66, 6, 6), CARD, VIEW, [box(155, 60, 380, 700)])).toEqual({ side: "right", along: 60 });
    expect(clearSpot(DOT, CARD, VIEW, [box(500, 60, 400, 700)])).toEqual({ side: "left", along: 60 });
  });

  it("is on screen when what it hangs from has been scrolled away", () => {
    expect(clearSpot(box(966, -320, 6, 6), CARD, VIEW, [box(155, 300, 300, 20)])).toEqual({ side: "bottom", along: 632 });
    expect(clearSpot(box(1328, 66, 6, 6), CARD, VIEW, [box(155, 300, 300, 20)])).toEqual({ side: "bottom", along: 652 });
  });

  it("stays on screen where nowhere is clear", () => {
    expect(clearSpot(DOT, CARD, VIEW, [box(100, 40, 800, 720)])).toBeNull();
  });
});
