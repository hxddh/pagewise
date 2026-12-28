import { describe, expect, it } from "vitest";
import { joinedLines } from "./quote-rect";

const box = (x: number, y: number, width: number, height = 10) => ({ x, y, width, height });

describe("the boxes of a line as one (56.0)", () => {
  it("joins the words of a justified line, with and without the spaces between them", () => {
    expect(joinedLines([box(60, 100, 30), box(90, 100, 3), box(93, 100, 40), box(142, 100, 20)])).toEqual([box(60, 100, 102)]);
    expect(joinedLines([box(60, 100, 30), box(94, 101, 40, 9), box(60, 114, 50), box(119, 114, 20)])).toEqual([box(60, 100, 74), box(60, 114, 79)]);
  });

  it("joins words read from the right", () => {
    expect(joinedLines([box(200, 100, 30), box(160, 100, 36)])).toEqual([box(160, 100, 70)]);
  });

  it("never reaches over the gap between two columns, however narrow, or two cells", () => {
    const columns = [0, 1, 2].flatMap((i) => [box(60, 100 + i * 14, 236), box(305, 100 + i * 14, 80), box(389, 100 + i * 14, 150)]);
    expect(joinedLines(columns).map((r) => [r.x, r.width])).toEqual([0, 1, 2].flatMap(() => [[60, 236], [305, 234]]));
    expect(joinedLines([box(60, 100, 30), box(110, 100, 30)])).toHaveLength(2);
  });

  it("leaves the lines of a turned page, side by side, as they are", () => {
    const lines = [box(60, 100, 10, 300), box(74, 100, 10, 300)];
    expect(joinedLines(lines)).toEqual(lines);
  });
});
