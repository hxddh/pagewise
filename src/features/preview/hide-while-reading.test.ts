// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hideWhileReadingOn } from "./hide-while-reading";

let wrap: HTMLElement;
let scroller: HTMLElement;
let bar: HTMLElement;
let off: () => void;

const scrollTo = (top: number) => {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new Event("scroll"));
};
const point = (x: number, y: number) =>
  wrap.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
const away = () => bar.dataset.away === "true";

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<div id="w"><div class="pdf-scroller"></div><div id="b"><input /></div></div>`;
  wrap = document.getElementById("w")!;
  scroller = wrap.querySelector(".pdf-scroller")!;
  bar = document.getElementById("b")!;
  bar.getBoundingClientRect = () => new DOMRect(300, 800, 480, 48);
  off = hideWhileReadingOn(wrap, bar);
  scrollTo(100);
});
afterEach(() => {
  off();
  vi.useRealTimers();
});

describe("the margin's ask bar while the reader scrolls (48.0)", () => {
  it("goes on the way down and is back once the scroll stops", () => {
    scrollTo(160);
    expect(away()).toBe(true);
    vi.advanceTimersByTime(500);
    scrollTo(220);
    vi.advanceTimersByTime(500);
    expect(away()).toBe(true);
    vi.advanceTimersByTime(300);
    expect(away()).toBe(false);
  });

  it("is back at once on the way up, or when the pointer comes near", () => {
    scrollTo(160);
    scrollTo(120);
    expect(away()).toBe(false);
    scrollTo(200);
    point(100, 100);
    expect(away()).toBe(true);
    point(500, 740);
    expect(away()).toBe(false);
  });

  it("stays while the pointer is on it or the caret is in it", () => {
    point(500, 820);
    scrollTo(160);
    expect(away()).toBe(false);
    point(100, 100);
    bar.querySelector("input")!.focus();
    scrollTo(260);
    expect(away()).toBe(false);
  });

  it("is shown again when it is let go of", () => {
    scrollTo(160);
    off();
    expect(away()).toBe(false);
  });
});
