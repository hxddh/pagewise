// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The passage, small, in a located chip's hover card when its page is not on
 * screen (v34) — the hover's highlight on the page only helps where the page
 * can be seen.
 */
const state = vi.hoisted(() => ({ inView: false, check: { status: "located", page: 7, rects: [{ x: 100, y: 500, width: 80, height: 12 }] } as Record<string, unknown>, render: vi.fn(async () => "blob:peek") }));
vi.mock("../lib/citation-check", () => ({
  cachedCitationCheck: () => state.check,
  checkCitation: () => new Promise(() => {}),
  withClaim: (c: unknown) => c,
  subscribeChecks: () => () => {},
  checksEpoch: () => 0,
}));
vi.mock("../lib/page-peek", async (orig) => ({
  ...(await orig<object>()),
  isPageInView: () => state.inView,
  renderPeek: state.render,
}));
vi.mock("../lib/doc-cache", () => ({ docCache: { get: () => ({ kind: "pdf", stamp: "s1" }) } }));
vi.mock("../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

import { CitationChip, CitationContext } from "./CitationChip";

const env = { path: "/doc.pdf", totalPages: 9, onReveal: () => {} };
const hover = () => {
  const view = render(
    <CitationContext.Provider value={env}>
      <CitationChip link={{ pages: [7], quote: "the passage", claim: "x" }} />
    </CitationContext.Provider>,
  );
  // Radix's HoverCard opens on a mouse pointer entering, after its delay.
  fireEvent.pointerEnter(view.container.querySelector("button.cite")!, { pointerType: "mouse" });
  fireEvent.mouseEnter(view.container.querySelector("button.cite")!);
  return view;
};

beforeEach(() => {
  vi.useFakeTimers();
  state.render.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("a located chip's hover card (v34)", () => {
  it("shows the passage's region when its page is off screen", async () => {
    state.inView = false;
    hover();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(state.render).toHaveBeenCalledTimes(1);
    const [path, , page, region] = state.render.mock.calls[0] as unknown as [string, string, number, { x: number; width: number }];
    expect([path, page]).toEqual(["/doc.pdf", 7]);
    expect(region.x).toBeLessThan(100);
    expect(region.width).toBeGreaterThan(80);
    expect(document.querySelector(".cite-hover-card .cite-peek img")?.getAttribute("src")).toBe("blob:peek");
  });

  it("draws nothing extra when the page is on screen", async () => {
    state.inView = true;
    hover();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(document.querySelector(".cite-hover-card")).not.toBeNull();
    expect(state.render).not.toHaveBeenCalled();
  });
});

describe("a flagged chip's hover card (54.0)", () => {
  it("says why it is flagged, with the part of the passage that differs", async () => {
    state.inView = true;
    const long = `${"The Supplier shall deliver the Goods. ".repeat(12)}interest at 4 percent a year above the base rate.`;
    state.check = { status: "mismatch", page: 7, unstated: ["6 percent"], passage: long };
    hover();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    const card = document.querySelector(".cite-hover-card")!;
    expect(card.querySelector(".cite-hover-verdict")?.textContent).toContain("level.check");
    expect(card.querySelector("blockquote")?.textContent).toContain("4 percent a year");
    cleanup();
    // The focus coming back to it is not a pointer resting on it.
    const view = render(
      <CitationContext.Provider value={env}>
        <CitationChip link={{ pages: [7], quote: "the passage", claim: "x" }} />
      </CitationContext.Provider>,
    );
    view.container.querySelector<HTMLButtonElement>("button.cite")!.focus();
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector(".cite-hover-card")).toBeNull();
  });
});
