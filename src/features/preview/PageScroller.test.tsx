// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedDocument } from "../../lib/types";
import type { ZoomMode } from "../../lib/zoom";

const measured: number[][] = [];
/** Per-page heights the fake measurer reports. Default: every page is Letter. */
let heightFor: (page: number) => number = () => 792;
let widthFor: (page: number) => number = () => 612;
/**
 * Answers held back until the test releases them.
 *
 * Real measurements arrive after the reader has already been looking at the
 * approximate layout for a moment — which is the whole reason the column can
 * reflow under them. A mock that answers inside the effect that asked can never
 * reproduce that.
 */
let deferred: Array<() => void> | null = null;
const flushMeasurements = () => {
  const pending = deferred ?? [];
  deferred = [];
  for (const answer of pending) answer();
};

vi.mock("../../lib/pdf", () => ({
  onPaintInvalidated: () => () => {},
  onDevicePixelRatioChange: () => () => {},
  retainPdfPage: () => () => {},
  measurePages: (
    _path: string,
    pages: number[],
    onMeasured: (m: Array<{ page: number; size: { width: number; height: number } }>) => void,
  ) => {
    measured.push([...pages]);
    const answer = () =>
      onMeasured(pages.map((page) => ({ page, size: { width: widthFor(page), height: heightFor(page) } })));
    if (deferred) deferred.push(answer);
    else answer();
    return Promise.resolve();
  },
  renderPageToCanvas: () => Promise.resolve({ cancelled: false }),
  renderTextLayer: () => Promise.resolve({ update: () => {}, dispose: () => {} }),
  tryApplyCachedPage: () => true,
  buildScaleKey: () => "k",
  effectiveRenderQuality: () => "high",
  isRasterHeavyPage: () => false,
  prerenderPageInIdle: () => {},
}));

vi.mock("../../lib/doc-text", () => ({ getPageTextLen: () => 0 }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const { PageScroller } = await import("./PageScroller");

const VIEWPORT_W = 800;
const VIEWPORT_H = 600;

function doc(totalPages: number): LoadedDocument {
  return {
    kind: "pdf",
    path: "/doc.pdf",
    name: "doc.pdf",
    totalPages,
    pages: [],
  } as unknown as LoadedDocument;
}

beforeEach(() => {
  measured.length = 0;
  heightFor = () => 792;
  widthFor = () => 612;
  deferred = null;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  // jsdom has no layout, so the container has no size of its own.
  Object.defineProperty(HTMLDivElement.prototype, "clientWidth", {
    configurable: true,
    get: () => VIEWPORT_W,
  });
  Object.defineProperty(HTMLDivElement.prototype, "clientHeight", {
    configurable: true,
    get: () => VIEWPORT_H,
  });
});

afterEach(cleanup);

function scrollTo(node: Element, top: number) {
  Object.defineProperty(node, "scrollTop", { configurable: true, writable: true, value: top });
  fireEvent.scroll(node);
}

/** Let the scroll position land: it is committed once per frame, by design. */
async function frame() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
}

/** The scroller as the app wires it: it reports the page, and is told it back. */
function Controlled({ totalPages, marginColumn, asking, zoom = "fit-width", onScaleResolved }: { totalPages: number; marginColumn?: boolean; asking?: boolean; zoom?: ZoomMode; onScaleResolved?: (scale: number) => void }) {
  const [page, setPage] = useState(1);
  return (
    <PageScroller
      doc={doc(totalPages)}
      page={page}
      onPageChange={setPage}
      zoom={zoom}
      quality="crisp"
      marginColumn={marginColumn}
      asking={asking}
      onScaleResolved={onScaleResolved}
    />
  );
}

function mountedPages(container: HTMLElement): number[] {
  return [...container.querySelectorAll(".pdf-page-slot")].map((el) =>
    Number(el.getAttribute("data-page")),
  );
}

/**
 * These are the first tests in this project that render a component.
 *
 * 6.0.0 shipped a scroller that could not scroll: the whole gesture the product
 * is built on, changed without ever being run. Every one of its defects was
 * found by reading, twice too late. What follows pins the behaviour that
 * reading missed.
 */
describe("PageScroller", () => {
  it("mounts only the pages near the viewport", async () => {
    const { container } = render(
      <PageScroller
        doc={doc(500)}
        page={1}
        onPageChange={() => {}}
        zoom="fit-width"
        quality="crisp"
      />,
    );

    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));
    // A 500-page document holds a handful of canvases, not 500.
    expect(mountedPages(container).length).toBeLessThan(6);
    expect(mountedPages(container)[0]).toBe(1);
  });

  it("measures a bounded window rather than every page", async () => {
    render(
      <PageScroller
        doc={doc(500)}
        page={1}
        onPageChange={() => {}}
        zoom="fit-width"
        quality="crisp"
      />,
    );

    await waitFor(() => expect(measured.length).toBeGreaterThan(0));
    const asked = new Set(measured.flat());
    expect(asked.has(1)).toBe(true);
    // Opening a document used to load all 500. The window plus its margin is
    // tens of pages, never hundreds.
    expect(asked.size).toBeLessThan(40);
  });

  it("reports the page the viewport is on when the reader scrolls", async () => {
    const onPageChange = vi.fn();
    const { container } = render(
      <PageScroller
        doc={doc(20)}
        page={1}
        onPageChange={onPageChange}
        zoom="fit-width"
        quality="crisp"
      />,
    );
    const scroller = container.querySelector(".pdf-scroller")!;
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));

    // Page height at fit-width: (800 - 48) / 612 * 792 ≈ 973, plus a 16px gap.
    const pageStride = Math.round((792 * (VIEWPORT_W - 48)) / 612) + 16;
    scrollTo(scroller, pageStride * 2 + 16);

    await waitFor(() => expect(onPageChange).toHaveBeenCalled());
    expect(onPageChange).toHaveBeenLastCalledWith(3);
  });

  it("mounts the pages it scrolled to, and drops the ones it left", async () => {
    // Controlled, as the app has it: the scroller reports the page and is told
    // it back. Pinning `page` while the reader scrolls elsewhere is not a state
    // the app can be in, and the scroller would rightly drag the view back to
    // the page it was still being told it was on.
    const { container } = render(<Controlled totalPages={50} />);
    const scroller = container.querySelector(".pdf-scroller")!;
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));

    const pageStride = Math.round((792 * (VIEWPORT_W - 48)) / 612) + 16;
    scrollTo(scroller, pageStride * 9 + 16);

    await waitFor(() => expect(mountedPages(container)).toContain(10));
    expect(mountedPages(container)).not.toContain(1);
  });

  it("releases the container reference when it unmounts", async () => {
    const seen: Array<HTMLDivElement | null> = [];
    const { unmount } = render(
      <PageScroller
        doc={doc(3)}
        page={1}
        onPageChange={() => {}}
        zoom="fit-width"
        quality="crisp"
        containerRef={(node) => seen.push(node)}
      />,
    );

    await waitFor(() => expect(seen.filter(Boolean).length).toBeGreaterThan(0));
    unmount();

    // React 19 calls a ref callback's cleanup instead of invoking it with null,
    // so the null has to come from the cleanup itself. Whoever holds this ref
    // otherwise keeps pointing at a node that has left the document.
    expect(seen[seen.length - 1]).toBeNull();
  });

  it("does not re-render mounted pages on every scroll event", async () => {
    const renderOverlays = vi.fn(() => null);
    const { container } = render(
      <PageScroller
        doc={doc(20)}
        page={1}
        onPageChange={() => {}}
        zoom="fit-width"
        quality="crisp"
        renderOverlays={renderOverlays}
      />,
    );
    const scroller = container.querySelector(".pdf-scroller")!;
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));

    const before = renderOverlays.mock.calls.length;
    // Ten scroll positions within the same page, each one committed on its own
    // frame: nothing about any mounted page has changed, so no mounted page
    // should render again. Before 6.1 each page was handed a fresh overlay
    // closure per render, so `memo` never matched and every mounted page —
    // with its highlight, mark, link and region layers — reconciled per frame.
    for (let i = 1; i <= 10; i++) {
      scrollTo(scroller, i * 4);
      await frame();
    }

    expect(renderOverlays.mock.calls.length).toBe(before);
  });

  it("keeps the reader's place when a page above them is measured", async () => {
    // Pages are measured as the reader reaches them, so a stretch that was
    // jumped over is still standing in at page 1's height. Measuring it moves
    // everything below — including the paragraph being read. Measured in a
    // browser before this was written down: on a sixty-page document, one
    // scroll up moved the text by nothing at all and a later one lost 488px of
    // it — most of a screen, mid-sentence.
    deferred = [];
    const { container } = render(<Controlled totalPages={40} />);
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await act(async () => flushMeasurements());
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));

    // Well past the measured window, so the pages between are still guesses.
    // Deliberately 300px INTO page 21 rather than at its top: at a page top the
    // effect that pulls the view back to the current page happens to land in
    // the right place on its own, and a test written there passes whether this
    // works or not. Mid-page is where a reader actually is.
    const pageStride = Math.round((792 * (VIEWPORT_W - 48)) / 612) + 16;
    scrollTo(scroller, pageStride * 20 + 300);
    await frame();
    await waitFor(() => expect(mountedPages(container)).toContain(21));

    const slotTop = () =>
      Number(
        (container.querySelector('.pdf-page-slot[data-page="21"]') as HTMLElement).style.top.replace(
          "px",
          "",
        ),
      );
    const before = { top: slotTop(), scroll: scroller.scrollTop };

    // Page 12 turns out to be twice the height everything was guessed at.
    heightFor = (page) => (page === 12 ? 1584 : 792);
    await act(async () => flushMeasurements());
    await waitFor(() => expect(slotTop()).not.toBe(before.top));

    // Whatever the column did to the page the reader is on, the scroll did the
    // same — so on screen it did not move at all.
    expect(scroller.scrollTop - before.scroll).toBe(slotTop() - before.top);
  });

  it("scrolls to a page the rest of the app navigated to", async () => {
    const onPageChange = vi.fn();
    const { container, rerender } = render(
      <PageScroller
        doc={doc(20)}
        page={1}
        onPageChange={onPageChange}
        zoom="fit-width"
        quality="crisp"
      />,
    );
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));

    rerender(
      <PageScroller
        doc={doc(20)}
        page={7}
        onPageChange={onPageChange}
        zoom="fit-width"
        quality="crisp"
      />,
    );

    await waitFor(() => expect(mountedPages(container)).toContain(7));
    expect(scroller.scrollTop).toBeGreaterThan(0);
    // Scrolling itself to a page must not echo back as the reader navigating.
    expect(onPageChange).not.toHaveBeenCalled();
  });
});

describe("scale changes (20.0)", () => {
  it("keeps the page, and the reader's place in it, when the scale changes", async () => {
    // The column opening narrows the page, so fit-width zooms out — every page
    // grows, and the text under the reader moves unless the scroll moves with
    // it. Until 20.0 the scroller excluded scale changes from its anchoring and
    // the page-sync effect jumped to the page's top: mid-sentence, the reader
    // lost their place. The fix anchors by ratio — same page, same fraction of
    // the way down it — so the drift is the layout's rounding.
    const { container, rerender } = render(<Controlled totalPages={40} />);
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));

    // 300px into page 5 rather than at its top: at a page top the old
    // jump-to-page-top behaviour lands in the right place on its own, and a
    // test written there passes whether the anchoring works or not.
    const pageStride = Math.round((792 * (VIEWPORT_W - 48)) / 612) + 16;
    scrollTo(scroller, pageStride * 4 + 300);
    await frame();
    await waitFor(() => expect(mountedPages(container)).toContain(5));

    const slot = () => container.querySelector('.pdf-page-slot[data-page="5"]') as HTMLElement;
    const top = () => parseFloat(slot().style.top);
    const height = () => parseFloat(slot().style.height);
    const before = { top: top(), height: height(), scroll: scroller.scrollTop };
    const ratio = (before.scroll - before.top) / before.height;

    rerender(<Controlled totalPages={40} zoom={0.9} />);
    await waitFor(() => expect(height()).not.toBe(before.height));

    // The same fraction of the same page, and the text therefore within a line
    // of where it was.
    const after = { top: top(), height: height(), scroll: scroller.scrollTop };
    expect((after.scroll - after.top) / after.height).toBeCloseTo(ratio, 2);
    expect(Math.abs(after.scroll - (after.top + ratio * after.height))).toBeLessThan(24);
    // And the page under the reader is still the page they were reading.
    await waitFor(() => expect(mountedPages(container)).toContain(5));
  });

  it("notes arriving in the margin move nothing (52.0)", async () => {
    const { container, rerender } = render(<Controlled totalPages={40} />);
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(0));
    scrollTo(scroller, 2_345);
    await frame();
    const seen = () => [scroller.scrollTop, scroller.style.cssText, ...[...container.querySelectorAll<HTMLElement>(".pdf-page-slot")].map((el) => el.style.cssText)];
    const before = seen();
    rerender(<Controlled totalPages={40} marginColumn />);
    await frame();
    await frame();
    expect(seen()).toEqual(before);
  });
});

describe("makes room for an answer beside it (59.0)", () => {
  const open = async (width: number, scroll: number, zoom: ZoomMode = "fit-width") => {
    Object.defineProperty(HTMLDivElement.prototype, "clientWidth", { configurable: true, get: () => width });
    const view = render(<Controlled totalPages={40} zoom={zoom} />);
    const scroller = view.container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(view.container).length).toBeGreaterThan(0));
    scrollTo(scroller, scroll);
    await frame();
    const page = () => view.container.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${mountedPages(view.container)[1]}"]`)!;
    const set = async (asking: boolean) => {
      view.rerender(<Controlled totalPages={40} zoom={zoom} asking={asking} />);
      await frame();
    };
    /** How far down its page the line 30% down the view is. */
    const line = () => (scroller.scrollTop + 0.3 * VIEWPORT_H - parseFloat(page().style.top)) / parseFloat(page().style.height);
    return { ...view, scroller, page, set, line };
  };

  it("once, with the line being read where it was, and puts all of it back", async () => {
    const { scroller, page, set, line } = await open(1200, 5_000);
    expect(page().style.width).toBe("920px");
    const read = line();
    await set(true);
    expect(page().style.width).toBe("808px");
    expect(Math.abs(line() - read) * parseFloat(page().style.height)).toBeLessThanOrEqual(1);
    await set(false);
    expect(page().style.width).toBe("920px");
    expect(scroller.scrollTop).toBe(5_000);
  });

  it("puts the top of the document back too, where the line cannot be held", async () => {
    const { scroller, set } = await open(1200, 0);
    await set(true);
    await set(false);
    expect(scroller.scrollTop).toBe(0);
  });

  it("goes on from where the reader has gone since", async () => {
    const { scroller, set, line } = await open(1200, 5_000);
    await set(true);
    scrollTo(scroller, scroller.scrollTop + 60);
    await frame();
    const read = line();
    await set(false);
    expect(scroller.scrollTop).toBeGreaterThan(5_040);
    expect(line()).toBeCloseTo(read, 2);
  });

  it("takes no more than 15% of the page, and nothing from a zoom of the reader's own", async () => {
    const small = await open(1100, 5_000);
    await small.set(true);
    expect(small.page().style.width).toBe("920px");
    expect(small.scroller.scrollTop).toBe(5_000);
    cleanup();
    const own = await open(1200, 5_000, 1.5);
    await own.set(true);
    expect(own.page().style.width).toBe("918px");
    expect(own.scroller.scrollTop).toBe(5_000);
  });

  it("leaves a landscape sheet of the file at its size", async () => {
    widthFor = (page) => (page === 3 ? 792 : 612);
    heightFor = (page) => (page === 3 ? 612 : 792);
    const { container, set } = await open(1200, 1_300);
    const widths = () => [2, 3].map((n) => container.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${n}"]`)!.style.width);
    const [, sheet] = widths();
    await set(true);
    expect(widths()).toEqual(["808px", sheet]);
  });
});

describe("a look at the whole page, and back (57.0)", () => {
  const start = async (zoom: "fit-page" | "two-page", from: "fit-width" | 2 = "fit-width") => {
    const view = render(<Controlled totalPages={40} zoom={from} />);
    const scroller = view.container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(view.container).length).toBeGreaterThan(0));
    const stride = Math.round((792 * (VIEWPORT_W - 48)) / 612) + 16;
    scrollTo(scroller, stride * 4 + 300);
    await frame();
    await frame();
    const was = scroller.scrollTop;
    view.rerender(<Controlled totalPages={40} zoom={zoom} />);
    await frame();
    await frame();
    expect(scroller.scrollTop).not.toBe(was);
    return { ...view, scroller, was };
  };

  it.each(["fit-page", "two-page"] as const)("from %s returns to the line", async (whole) => {
    const { rerender, scroller, was } = await start(whole);
    rerender(<Controlled totalPages={40} zoom="fit-width" />);
    await frame();
    expect(Math.abs(scroller.scrollTop - was)).toBeLessThanOrEqual(1);
  });

  it("at a zoom of the reader's own too", async () => {
    const { rerender, scroller, was } = await start("fit-page", 2);
    rerender(<Controlled totalPages={40} zoom={2} />);
    await frame();
    expect(Math.abs(scroller.scrollTop - was)).toBeLessThanOrEqual(1);
  });

  it("not once the reader has scrolled there", async () => {
    const { rerender, scroller, was } = await start("fit-page");
    scrollTo(scroller, scroller.scrollTop + 900);
    await frame();
    await frame();
    rerender(<Controlled totalPages={40} zoom="fit-width" />);
    await frame();
    expect(Math.abs(scroller.scrollTop - was)).toBeGreaterThan(400);
  });
});

describe("hot-reload (30.1)", () => {
  it("re-measures pages when a recompile changes geometry but not the page count", async () => {
    const props = { page: 1, onPageChange: () => {}, zoom: "fit-width" as const, quality: "crisp" as const };
    const { rerender } = render(<PageScroller doc={{ ...doc(3), stamp: "a" }} {...props} />);
    await waitFor(() => expect(measured.flat()).toContain(1));
    const before = measured.length;
    // Same path, same page count, new snapshot: portrait became landscape.
    heightFor = () => 400;
    rerender(<PageScroller doc={{ ...doc(3), stamp: "b" }} {...props} />);
    await waitFor(() => expect(measured.slice(before).flat()).toContain(1));
  });
});

describe("two pages side by side (48.0)", () => {
  function Paired() {
    const [page, setPage] = useState(3);
    const [zoom, setZoom] = useState<number | "two-page">("two-page");
    return (
      <>
        <output>{page}</output>
        <PageScroller doc={doc(10)} page={page} onPageChange={setPage} zoom={zoom} quality="crisp" onPinchZoom={(z) => setZoom(z)} />
      </>
    );
  }

  it("keeps the whole of the next row mounted", async () => {
    const { container } = render(<Paired />);
    await frame();
    const pages = mountedPages(container);
    expect(pages).toContain(5);
    expect(pages).toContain(6);
    expect(pages).toContain(1);
  });

  it("zooms into the page under the fingers", async () => {
    const { container } = render(<Paired />);
    await frame();
    const slot = container.querySelector('.pdf-page-slot[data-page="4"]')!;
    act(() => {
      fireEvent(slot, new WheelEvent("wheel", { ctrlKey: true, deltaY: -20, clientX: 600, clientY: 200, bubbles: true, cancelable: true }));
    });
    await frame();
    expect(container.querySelector("output")!.textContent).toBe("4");
  });

  it("goes a step of 12% for a notch of the wheel (60.0)", async () => {
    const zoomed = vi.fn();
    const { container } = render(<PageScroller doc={doc(3)} page={1} onPageChange={() => {}} zoom={1} quality="crisp" onPinchZoom={zoomed} />);
    await frame();
    act(() => void fireEvent(container.querySelector(".pdf-page-slot")!, new WheelEvent("wheel", { ctrlKey: true, deltaY: -100, bubbles: true, cancelable: true })));
    expect(zoomed).toHaveBeenCalledWith(1.12, false);
  });
});

describe("a target across pages of different widths (48.0)", () => {
  // Page 1 is 900 wide and page 2 is 1800: the column is as wide as the widest, 1800,
  // and page 1 starts 450 into it.
  function open(scrollLeft: number, leftFraction: number) {
    widthFor = (page) => (page === 1 ? 900 : 1800);
    heightFor = () => 400;
    const props = { doc: doc(2), page: 1, onPageChange: () => {}, zoom: 1, onZoomChange: () => {} };
    const view = render(<PageScroller {...(props as unknown as Parameters<typeof PageScroller>[0])} />);
    const node = view.container.querySelector<HTMLElement>(".pdf-scroller")!;
    node.scrollLeft = scrollLeft;
    const scrollTarget = { page: 1, topFraction: 0.1, heightFraction: 0.05, leftFraction, widthFraction: 0.05, nonce: 1 };
    view.rerender(<PageScroller {...({ ...props, scrollTarget } as unknown as Parameters<typeof PageScroller>[0])} />);
    return { node, column: view.container.querySelector<HTMLElement>(".pdf-scroller-column")! };
  }

  it("leaves a target that shows where it is", () => {
    const { node, column } = open(1000, 0.9);
    expect(column.style.minWidth).toBe("1800px");
    expect(node.scrollLeft).toBe(1000);
  });

  it("brings one that does not show to the middle", () => {
    const { node } = open(0, 0.9);
    const left = 450 + 0.9 * 900;
    expect(Math.abs(node.scrollLeft + VIEWPORT_W / 2 - (left + 22.5))).toBeLessThan(40);
  });
});

describe("a wide page among narrow ones (54.0)", () => {
  /** Where a page's left edge stands in the view, as the browser would centre it in the column. */
  const leftInView = (container: HTMLElement, page: number) => {
    const node = container.querySelector<HTMLElement>(".pdf-scroller")!;
    const column = parseFloat(container.querySelector<HTMLElement>(".pdf-scroller-column")!.style.minWidth);
    const slot = container.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"]`)!;
    return Math.max(VIEWPORT_W, column + 48) / 2 - parseFloat(slot.style.width) / 2 - node.scrollLeft;
  };
  const mixed = () => {
    widthFor = (page) => (page % 2 === 0 ? 1000 : 612);
    heightFor = (page) => (page % 2 === 0 ? 612 : 792);
  };

  it("is fitted on its own in fit-width, and the others keep their size", async () => {
    mixed();
    const { container } = render(<Controlled totalPages={6} />);
    await frame();
    const width = (p: number) => container.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${p}"]`)!.style.width;
    expect(width(1)).toBe("752px");
    expect(width(2)).toBe("752px");
  });

  it("moves no page sideways as it is measured or scrolled to, at any zoom", async () => {
    mixed();
    deferred = [];
    const { container } = render(<Controlled totalPages={40} zoom={1} />);
    await frame();
    const node = container.querySelector<HTMLElement>(".pdf-scroller")!;
    await act(async () => flushMeasurements());
    const before = leftInView(container, 1);
    expect(before).toBe((VIEWPORT_W - 612) / 2);
    for (const top of [300, 600, 900]) {
      scrollTo(node, top);
      await frame();
      await act(async () => flushMeasurements());
      const shown = container.querySelector('.pdf-page-slot[data-page="1"]') ? 1 : 3;
      expect(leftInView(container, shown)).toBe(before);
    }
  });

  it("names, and zooms from, the scale of the page being read", async () => {
    mixed();
    const scales: number[] = [];
    const view = (page: number) => (
      <PageScroller doc={doc(6)} page={page} onPageChange={() => {}} zoom="fit-width" quality="crisp" onScaleResolved={(s) => scales.push(s)} />
    );
    const { rerender } = render(view(1));
    await frame();
    expect(scales.at(-1)).toBeCloseTo(752 / 612);
    rerender(view(2));
    await frame();
    expect(scales.at(-1)).toBeCloseTo(752 / 1000);
  });
});

it("brings a target out from under the margin's answer (54.0)", async () => {
  const props = { doc: doc(3), page: 1, onPageChange: () => {}, zoom: 1 as const, quality: "crisp" as const };
  const { container, rerender } = render(<PageScroller {...props} />);
  await frame();
  const node = container.querySelector<HTMLElement>(".pdf-scroller")!;
  // Page 1 is 792 tall in a view of 600: 430px down shows, and the card covers the view from 300px.
  const at = { page: 1, topFraction: 430 / 792, heightFraction: 0.02 };
  rerender(<PageScroller {...props} scrollTarget={{ ...at, nonce: 1 }} />);
  expect(node.scrollTop).toBe(0);
  node.style.setProperty("--margin-ask-clearance", "300px");
  rerender(<PageScroller {...props} scrollTarget={{ ...at, nonce: 2 }} />);
  expect(430 + 16 - node.scrollTop).toBeLessThan(200);
});

it("reopens at a line far down, though the scroll was first held to the height from before (54.0)", async () => {
  const props = { doc: doc(2), page: 2, onPageChange: () => {}, zoom: "fit-width" as const, quality: "crisp" as const };
  // WebKit on a Mac: for some frames more a scroll ends where the pages, not yet fitted, did.
  let held = 400;
  let top = 0;
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
  Object.defineProperty(HTMLElement.prototype, "scrollTop", { configurable: true, get: () => top, set: (v: number) => (top = Math.min(v, held)) });
  try {
    const { container } = render(<PageScroller {...props} scrollTarget={{ page: 2, topFraction: 0.3, heightFraction: 0.05, exact: true, nonce: 1 }} />);
    for (let i = 0; i < 4; i++) await frame();
    held = Infinity;
    for (let i = 0; i < 3; i++) await frame();
    const slot = container.querySelector<HTMLElement>('.pdf-page-slot[data-page="2"]')!;
    const at = parseFloat(slot.style.top) + 0.3 * parseFloat(slot.style.height);
    expect(at).toBeGreaterThan(400);
    expect(Math.abs(top - at)).toBeLessThan(2);
  } finally {
    if (own) Object.defineProperty(HTMLElement.prototype, "scrollTop", own);
    else delete (HTMLElement.prototype as { scrollTop?: number }).scrollTop;
  }
});

describe("whole pages (53.0)", () => {
  const view = (page: number, zoom: "fit-width" | "fit-page" | "two-page") => (
    <PageScroller doc={doc(10)} page={page} onPageChange={() => {}} zoom={zoom} quality="crisp" />
  );
  const topOf = (container: HTMLElement, page: number) =>
    parseFloat(container.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"]`)!.style.top);

  it.each(["fit-page", "two-page"] as const)("%s starts at the top of the page the reader was in the middle of", async (zoom) => {
    const { container, rerender } = render(view(5, "fit-width"));
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(container)).toContain(5));
    scrollTo(scroller, topOf(container, 5) + 300);
    await frame();
    rerender(view(5, zoom));
    await frame();
    expect(scroller.scrollTop).toBe(topOf(container, 5) - 16);
  });

  it("a step onto a page of another size goes to that page", async () => {
    heightFor = (page) => (page === 6 ? 400 : 792);
    const { container, rerender } = render(view(5, "fit-page"));
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(container)).toContain(6));
    rerender(view(6, "fit-page"));
    await frame();
    expect(scroller.scrollTop).toBe(topOf(container, 6) - 16);
  });
});

describe("a selection over a page break (53.0)", () => {
  it("keeps every page it runs over while the reader is elsewhere, and lets them go with it", async () => {
    const { container } = render(<Controlled totalPages={40} />);
    const scroller = container.querySelector(".pdf-scroller")! as HTMLDivElement;
    await waitFor(() => expect(mountedPages(container)).toContain(2));
    const wordsOf = (page: number) => container.querySelector(`.pdf-page-slot[data-page="${page}"] .pdf-page-number`)!.firstChild!;
    window.getSelection()!.setBaseAndExtent(wordsOf(1), 0, wordsOf(2), 1);
    act(() => void document.dispatchEvent(new Event("selectionchange")));
    scrollTo(scroller, 30_000);
    await frame();
    await waitFor(() => expect(mountedPages(container).length).toBeGreaterThan(2));
    expect(mountedPages(container).slice(0, 2)).toEqual([1, 2]);
    window.getSelection()!.removeAllRanges();
    act(() => void document.dispatchEvent(new Event("selectionchange")));
    expect(mountedPages(container)).not.toContain(1);
    expect(mountedPages(container)).not.toContain(2);
  });
});

describe("the reader's line, where the column ends sooner (58.0)", () => {
  /** jsdom lays nothing out: a scroller that is held at its end, as the browser holds one. */
  function laidOut(scroller: HTMLElement, tail: () => number) {
    let top = 0;
    const total = () => parseFloat(scroller.querySelector<HTMLElement>(".pdf-scroller-column")!.style.height);
    const end = () => Math.max(0, total() + tail() - VIEWPORT_H);
    Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => (top = Math.min(top, end())), set: (v: number) => (top = Math.max(0, Math.min(v, end()))) });
    const last = scroller.lastElementChild!;
    Object.defineProperty(last, "offsetTop", { configurable: true, get: total });
    Object.defineProperty(last, "offsetHeight", { configurable: true, get: tail });
  }
  const shown = async (el: React.ReactElement, rerender: (el: React.ReactElement) => void, scroller: Element) => {
    rerender(el);
    fireEvent.scroll(scroller);
    await frame();
    return scroller.scrollTop;
  };

  it("is gone back to from Fit page and from a smaller zoom, near the end and at the very end", async () => {
    const { container, rerender } = render(<Controlled totalPages={8} />);
    const scroller = container.querySelector<HTMLElement>(".pdf-scroller")!;
    laidOut(scroller, () => 60);
    for (const at of [6_300, 1e6]) {
      scroller.scrollTop = at;
      fireEvent.scroll(scroller);
      await frame();
      const was = scroller.scrollTop;
      for (const zoom of ["fit-page", 0.5] as const) {
        expect(await shown(<Controlled totalPages={8} zoom={zoom} />, rerender, scroller)).toBeLessThan(was / 1.5);
        expect(await shown(<Controlled totalPages={8} />, rerender, scroller)).toBeCloseTo(was, 0);
      }
    }
  });

  it("does not take down the page being read to draw it again", async () => {
    const { container, rerender } = render(<Controlled totalPages={8} />);
    const scroller = container.querySelector<HTMLElement>(".pdf-scroller")!;
    laidOut(scroller, () => 0);
    scroller.scrollTop = 6_300;
    fireEvent.scroll(scroller);
    await frame();
    const page = container.querySelector('.pdf-page-slot[data-page="7"]')!;
    await shown(<Controlled totalPages={8} zoom={0.5} />, rerender, scroller);
    expect(container.contains(page)).toBe(true);
  });
});
