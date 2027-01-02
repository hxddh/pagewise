import { expect, it } from "vitest";
import { clearAlong } from "./beside-words";

const box = (left: number, right: number, top = 40, bottom = 60) => ({ left, right, top, bottom });
const view = { left: 0, right: 1000 };
const bar = box(300, 500, 30, 62);
const own = box(320, 460, 70, 90);

it("stays where no words are under it", () => {
  expect(clearAlong(bar, own, [box(0, 1000, 0, 30), box(0, 290)], view)).toBe(300);
});
it("moves to the room after a short line (61.0)", () => {
  expect(clearAlong(bar, own, [box(100, 340)], view)).toBe(348);
});
it("moves before the words where that is nearer", () => {
  expect(clearAlong(bar, own, [box(480, 900)], view)).toBe(272);
});
it("stays over its own words, and in view: with no such place it is left where it is", () => {
  expect(clearAlong(bar, own, [box(100, 470)], view)).toBe(300);
  expect(clearAlong(bar, own, [box(100, 340)], { left: 0, right: 540 })).toBe(300);
});
