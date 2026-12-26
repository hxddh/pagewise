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
const wheelTo = (top: number) => {
  scroller.dispatchEvent(new Event("wheel", { bubbles: true }));
  scrollTo(top);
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
  it("goes on the way down and rests small once the scroll stops (51.0), full again on the way up", () => {
    wheelTo(160);
    expect(away()).toBe(true);
    vi.advanceTimersByTime(500);
    wheelTo(220);
    vi.advanceTimersByTime(500);
    expect(away()).toBe(true);
    vi.advanceTimersByTime(300);
    expect(bar.dataset.away).toBe("small");
    wheelTo(180);
    expect(bar.dataset.away).toBeUndefined();
  });

  it("is full again from small when the pointer comes near", () => {
    wheelTo(160);
    vi.advanceTimersByTime(800);
    point(100, 100);
    expect(bar.dataset.away).toBe("small");
    point(500, 740);
    expect(bar.dataset.away).toBeUndefined();
  });

  it("is back at once on the way up, or when the pointer comes near", () => {
    wheelTo(160);
    wheelTo(120);
    expect(away()).toBe(false);
    wheelTo(200);
    point(100, 100);
    expect(away()).toBe(true);
    point(500, 740);
    expect(away()).toBe(false);
  });

  it("stays while the pointer is on it or the caret is in it", () => {
    point(500, 820);
    wheelTo(160);
    expect(away()).toBe(false);
    point(100, 100);
    bar.querySelector("input")!.focus();
    wheelTo(260);
    expect(away()).toBe(false);
  });

  it("is shown again when it is let go of", () => {
    wheelTo(160);
    off();
    expect(away()).toBe(false);
  });

  it("counts the first page key, and the keys that turn a page (54.0)", () => {
    off();
    off = hideWhileReadingOn(wrap, bar);
    for (const [key, top] of [["PageDown", 700], ["ArrowRight", 1400], ["j", 2100]] as const) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key }));
      scrollTo(top);
      expect(away(), key).toBe(true);
      scrollTo(top - 50);
      vi.advanceTimersByTime(1000);
    }
  });

  it("rests small where whole pages are shown, and is full while the pointer is near (54.0)", () => {
    off();
    off = hideWhileReadingOn(wrap, bar, true);
    vi.advanceTimersByTime(800);
    expect(bar.dataset.away).toBe("small");
    point(500, 740);
    vi.advanceTimersByTime(2000);
    expect(bar.dataset.away).toBeUndefined();
    point(100, 100);
    vi.advanceTimersByTime(800);
    expect(bar.dataset.away).toBe("small");
    wheelTo(60);
    vi.advanceTimersByTime(800);
    expect(bar.dataset.away).toBe("small");
  });

  it("stays when something else moves the document: Next page, a citation, a search hit", () => {
    scrollTo(900);
    expect(away()).toBe(false);
    wheelTo(960);
    vi.advanceTimersByTime(1500);
    scrollTo(2000);
    expect(away()).toBe(false);
  });
});
