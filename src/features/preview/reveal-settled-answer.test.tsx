// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useRevealSettledAnswer } from "./reveal-settled-answer";

/**
 * 36.0.0: a margin question on page 1 whose answer cites a table lower on the
 * page — the reply card gave way to a card at y=1349 in a 900px window, and the
 * reader saw nothing. The answer's card is brought into view when it settles.
 */
function card(top: number, left = 100) {
  const el = document.createElement("button");
  el.getBoundingClientRect = () => ({ top, bottom: top + 40, left: left, right: left + 200, width: 200, height: 40, x: 0, y: top, toJSON() {} });
  el.scrollIntoView = vi.fn();
  return el;
}

beforeEach(() => vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => (cb(0), 0)));
afterEach(() => vi.unstubAllGlobals());

describe("a settled margin answer is brought into view (37.0)", () => {
  it("judges the card where it settles, not where its first frame drew it", () => {
    const moving = card(56);
    let frames = 0;
    moving.getBoundingClientRect = () => {
      const top = (frames += 1) <= 3 ? 56 : 1349;
      return { top, bottom: top + 40, left: 100, right: 300, width: 200, height: 40, x: 0, y: top, toJSON() {} };
    };
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [moving]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    expect(moving.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("scrolls to the answer's card when it settles below the fold", () => {
    const below = card(1349);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [below]), {
      initialProps: { busy: true },
    });
    expect(below.scrollIntoView).not.toHaveBeenCalled();
    rerender({ busy: false });
    expect(below.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("leaves the page alone when the card is already in view", () => {
    const visible = card(300);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [visible]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    expect(visible.scrollIntoView).not.toHaveBeenCalled();
  });

  it("never moves the page for an answer that was already settled", () => {
    const below = card(1349);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [below]), {
      initialProps: { busy: false },
    });
    rerender({ busy: false });
    expect(below.scrollIntoView).not.toHaveBeenCalled();
  });

  it("leaves a reader who scrolled meanwhile where they chose to look", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    const below = card(1349);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [below]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    window.dispatchEvent(new WheelEvent("wheel"));
    while (frames.length) frames.shift()!(0);
    expect(below.scrollIntoView).not.toHaveBeenCalled();
  });

  it("stays put when the answer's card on this page is in view, though a neighbour's is not (Codex, #220)", () => {
    const above = card(-1200);
    const here = card(300);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [above, here]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    expect(above.scrollIntoView).not.toHaveBeenCalled();
    expect(here.scrollIntoView).not.toHaveBeenCalled();
  });

  it("brings in the nearest card when none is in view", () => {
    const farAbove = card(-3000);
    const justBelow = card(1000);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [farAbove, justBelow]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    expect(justBelow.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(farAbove.scrollIntoView).not.toHaveBeenCalled();
  });

  it("counts a card clipped above the document's scrollport as out of view (Codex, #220)", () => {
    const scroller = document.createElement("div");
    scroller.className = "pdf-scroller";
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 900, left: 0, right: 1024, width: 1024, height: 800, x: 0, y: 100, toJSON() {} });
    const underToolbar = card(40); // bottom 80: inside the window, above the scroller
    scroller.appendChild(underToolbar);
    document.body.appendChild(scroller);
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [underToolbar]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    expect(underToolbar.scrollIntoView).toHaveBeenCalledTimes(1);
    scroller.remove();
  });

  it("stays put while the margin reply still shows the answer (Codex, #220)", () => {
    const neighbour = card(1349);
    const { rerender } = renderHook(
      ({ busy }) => useRevealSettledAnswer("a1", busy, () => [neighbour], () => true),
      { initialProps: { busy: true } },
    );
    rerender({ busy: false });
    expect(neighbour.scrollIntoView).not.toHaveBeenCalled();
  });

  it("counts a card past the scrollport's right edge as out of view when zoomed wide (Codex, #220)", () => {
    const offRight = card(300, 1400); // jsdom's window is 1024 wide
    const { rerender } = renderHook(({ busy }) => useRevealSettledAnswer("a1", busy, () => [offRight]), {
      initialProps: { busy: true },
    });
    rerender({ busy: false });
    expect(offRight.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
