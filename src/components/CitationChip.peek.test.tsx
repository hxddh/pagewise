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

// Where the card is asked to be: jsdom lays nothing out.
const sides = vi.hoisted(() => [] as [string, number][]);
vi.mock("radix-ui", async (orig) => {
  const real = await orig<typeof import("radix-ui")>();
  const Content = (props: { side: string; sideOffset: number }) => {
    sides.push([props.side, props.sideOffset]);
    return <real.HoverCard.Content {...(props as object)} />;
  };
  return { ...real, HoverCard: { ...real.HoverCard, Content } };
});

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
    // The picture is the passage (58.0): its words are not written out over it, but they are its name and the chip's.
    expect(document.querySelector(".cite-hover-card blockquote")).toBeNull();
    expect(document.querySelector(".cite-hover-card img")?.getAttribute("alt")).toBe("the passage");
    expect(document.querySelector("button.cite")?.getAttribute("aria-label")).toContain("the passage");
  });

  it("writes the words out when there is no picture after all (58.0)", async () => {
    state.inView = false;
    state.render.mockRejectedValueOnce(new Error("no"));
    hover();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(document.querySelector(".cite-hover-card .cite-peek")).toBeNull();
    expect(document.querySelector(".cite-hover-card blockquote")?.textContent).toContain("the passage");
  });

  it("does not lie over the sentence it judges (58.0)", async () => {
    // A chip at the window's foot: its card opens upwards, over the sentence it stands after, unless it is moved past it.
    state.inView = true;
    const rect = (el: Element) => (el.classList.contains("cite") ? new DOMRect(300, 740, 10, 14) : new DOMRect(0, 0, 0, 0));
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return rect(this);
    });
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect(20, 700, 300, 54)] as never);
    const size = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
    const wide = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(340);
    const view = render(
      <CitationContext.Provider value={env}>
        <span className="cite-claim">The sentence.</span>
        <CitationChip link={{ pages: [7], quote: "the passage", claim: "x" }} />
      </CitationContext.Provider>,
    );
    fireEvent.pointerEnter(view.container.querySelector("button.cite")!, { pointerType: "mouse" });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(sides.at(-1)).toEqual(["top", 44]);
    size.mockRestore();
    wide.mockRestore();
    vi.restoreAllMocks();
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
