// @vitest-environment jsdom
/**
 * A standalone image reads like a page (v31.1): zoom, a selectable layer of
 * the words OCR read on it, and the search and citation highlights a PDF page
 * gets — all through the page's own overlay path, not a second one.
 */
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const toolbar = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
const WORDS = vi.hoisted(() => [
  { text: "Revenue", rect: { x: 10, y: 150, width: 60, height: 12 } },
  { text: "fell", rect: { x: 76, y: 150, width: 30, height: 12 } },
]);

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}` }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../i18n", () => ({ useI18n: () => ({ t: (k: string) => k, locale: "en" }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../lib/preferences", () => ({ loadPreferences: async () => ({ previewQuality: "crisp" }) }));
vi.mock("../../components/PreviewToolbar", () => ({
  PreviewToolbar: (props: Record<string, unknown>) => {
    toolbar.props = props;
    return null;
  },
}));
const search = vi.hoisted(() => ({ jump: null as null | ((page: number, query: string, match?: number) => void) }));
vi.mock("../../components/DocumentSearch", () => ({
  DocumentSearch: (props: { onJumpToPage: (page: number, query: string, match?: number) => void }) => {
    search.jump = props.onJumpToPage;
    return null;
  },
}));
vi.mock("../../lib/finding-anchors", () => ({
  pageRuns: async () => ({ items: WORDS, reason: "ok", source: "ocr" }),
  placeFinding: async () => ({ status: "absent" }),
}));
vi.mock("./ReadingLine", () => ({ ReadingLine: () => null }));
const selection = vi.hoisted(() => ({ current: null as null | Record<string, unknown>, clear: vi.fn() }));
const region = vi.hoisted(() => ({ onRegion: null as null | ((rect: DOMRect, box: DOMRect) => void) }));
vi.mock("./RegionSelectLayer", () => ({
  RegionSelectLayer: (props: { onRegion: (rect: DOMRect, box: DOMRect) => void }) => {
    region.onRegion = props.onRegion;
    return null;
  },
}));
vi.mock("./region-snapshot", () => ({ readRegion: async () => "Revenue", regionSnapshot: () => "" }));
vi.mock("./useAskSelection", () => ({ useAskSelection: () => [selection.current, selection.clear] }));
vi.mock("../../document/index-queue", () => ({ indexPageInBackground: vi.fn(), OCR_TRUSTED_CONFIDENCE: 60 }));
vi.mock("../../lib/ocr/ocr-service", () => ({
  cachedOcrPage: () => undefined,
  ocrEnabled: () => true,
  getCachedOcrWords: () => WORDS,
}));
vi.mock("../../lib/pdf", () => ({
  getPageGeometry: async () => ({
    viewportWidth: 200,
    viewportHeight: 200,
    toPdfPoint: (x: number, y: number) => [x, 200 - y],
    toViewportPoint: (x: number, y: number) => [x, 200 - y],
    view: [0, 0, 200, 200],
  }),
  extractRegion: vi.fn(),
  clearPageBitmapCache: () => {},
  imageSrc: (path: string, stamp: string) => `asset://${path}?v=${stamp}`,
}));

import { PreviewPane } from "./PreviewPane";
import { indexPageInBackground } from "../../document/index-queue";
import type { LoadedDocument } from "../../lib/types";

afterEach(() => {
  cleanup();
  toolbar.props = null;
});

const IMAGE: LoadedDocument = {
  path: "/scan.png",
  name: "scan.png",
  kind: "image",
  pages: [{ page: 1, text: "Revenue fell", source: "ocr" }],
  totalPages: 1,
  stamp: "s1",
};

function mount(extra: Partial<Parameters<typeof PreviewPane>[0]> = {}) {
  return render(<PreviewPane doc={IMAGE} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} {...extra} />);
}

describe("a page is recognised only once it is known to have no words", () => {
  it("waits while the file's own words are still being read (61.0)", async () => {
    const read = vi.mocked(indexPageInBackground);
    read.mockClear();
    const empty: LoadedDocument = { ...IMAGE, pages: [{ page: 1, text: "", source: "native" }] };
    const view = render(<PreviewPane doc={{ ...empty, extracting: true }} page={1} onPageChange={() => {}} />);
    await act(() => new Promise<void>((r) => setTimeout(r, 300)));
    expect(read).not.toHaveBeenCalled();
    view.rerender(<PreviewPane doc={empty} page={1} onPageChange={() => {}} />);
    await waitFor(() => expect(read).toHaveBeenCalledWith("/scan.png", 1));
  });
});

describe("a standalone image as a page (v31.1)", () => {
  it("can be zoomed", () => {
    mount();
    expect(toolbar.props?.zoomDisabled).toBeFalsy();
  });

  it("can be boxed, to mark or cite a region of it (D5)", () => {
    mount();
    expect(toolbar.props?.onToggleRegionMode).toBeTypeOf("function");
  });

  it("sits in a page slot, so selections and overlays find their page", () => {
    const view = mount();
    const slot = view.container.querySelector<HTMLElement>('.pdf-page-slot[data-page="1"]');
    expect(slot, "the image is not in a page slot").not.toBeNull();
    expect(slot!.querySelector("img.preview-image")).not.toBeNull();
  });

  /** The image's own pixels and the scroller's room, as a browser would report them. */
  function size(view: ReturnType<typeof mount>, natural: [number, number], room: [number, number]) {
    const scroller = view.container.querySelector<HTMLElement>(".image-scroller")!;
    Object.defineProperty(scroller, "clientWidth", { value: room[0], configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: room[1], configurable: true });
    const img = view.container.querySelector<HTMLImageElement>("img.preview-image")!;
    Object.defineProperty(img, "naturalWidth", { value: natural[0] });
    Object.defineProperty(img, "naturalHeight", { value: natural[1] });
    img.dispatchEvent(new Event("load"));
    return { scroller, slot: view.container.querySelector<HTMLElement>(".pdf-page-slot")! };
  }

  it("fits the scroller's width and height at Fit Page, whatever the image's size (Codex on #187)", async () => {
    const view = mount();
    act(() => (toolbar.props!.onZoomChange as (z: string) => void)("fit-page"));
    // A wide image in a 900 × 600 room: limited by the width.
    const { slot } = size(view, [4000, 1000], [900, 600]);
    await waitFor(() => expect(slot.style.width).toBe("900px"));
    expect(slot.style.height).toBe("225px");
  });

  it("scrolls a search hit below the fold into view (Codex on #187)", async () => {
    const view = mount();
    act(() => (toolbar.props!.onZoomChange as (z: string) => void)("fit-width"));
    const { scroller, slot } = size(view, [1000, 4000], [1000, 600]);
    await waitFor(() => expect(slot.style.width).toBe("1000px"));
    Object.defineProperty(slot, "offsetHeight", { value: 4000 });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo as typeof scroller.scrollTo;
    // "Revenue" lies a quarter of the way down a 4,000px image, past the 600px the scroller shows.
    act(() => search.jump!(1, "Revenue", 0));
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    const top = (scrollTo.mock.calls[0]![0] as ScrollToOptions).top!;
    const hit = Number.parseFloat(view.container.querySelector<HTMLElement>(".search-highlight-focus")!.style.top) / 100 * 4000;
    expect(hit).toBeGreaterThan(600);
    expect(hit >= top && hit < top + 600).toBe(true);
  });

  it("carries a selectable layer of the words OCR read", async () => {
    const view = mount();
    size(view, [200, 200], [400, 400]);
    await waitFor(() =>
      expect(view.container.querySelectorAll(".pdf-text-layer [data-ocr-word]").length).toBeGreaterThan(0),
    );
  });

  it("keeps the words, and the selection in them, when it is zoomed (53.0)", async () => {
    const view = mount();
    act(() => void size(view, [200, 200], [700, 700]));
    const words = await waitFor(() => view.container.querySelector("[data-ocr-word]") ?? Promise.reject(new Error("no words")));
    act(() => (toolbar.props!.onZoomChange as (z: number) => void)(2));
    await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    expect(view.container.querySelector("[data-ocr-word]")).toBe(words);
    expect(view.container.querySelector<HTMLElement>(".pdf-text-layer")!.style.transform).toBe("scale(2)");
  });

  it("lights a search hit", async () => {
    const view = mount();
    act(() => search.jump!(1, "Revenue", 0));
    await waitFor(() => expect(view.container.querySelector(".search-highlight-focus")).not.toBeNull());
  });

  it("puts the light of a closed search out with Escape, once nothing else wants the key (57.0)", async () => {
    const view = mount();
    const lit = () => view.container.querySelector(".search-highlight-focus");
    const escape = (from: Element = document.body) => act(() => void fireEvent.keyDown(from, { key: "Escape" }));
    act(() => search.jump!(1, "Revenue", 0));
    await waitFor(() => expect(lit()).not.toBeNull());
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    escape();
    dialog.remove();
    const field = view.container.appendChild(document.createElement("input"));
    escape(field);
    document.getSelection()!.selectAllChildren(view.container);
    escape();
    expect(lit()).not.toBeNull();
    document.getSelection()!.removeAllRanges();
    escape();
    await waitFor(() => expect(lit()).toBeNull());
  });

  it("lights a followed citation", async () => {
    const view = mount({
      revealedCitation: { page: 1, rects: [{ x: 10, y: 150, width: 96, height: 12 }], nonce: 1 },
    });
    await waitFor(() => expect(view.container.querySelector(".citation-highlight")).not.toBeNull());
  });

  it("scrolls a followed citation below the fold into view (D5)", async () => {
    const view = mount();
    act(() => (toolbar.props!.onZoomChange as (z: string) => void)("fit-width"));
    const { scroller, slot } = size(view, [1000, 4000], [1000, 600]);
    await waitFor(() => expect(slot.style.width).toBe("1000px"));
    Object.defineProperty(slot, "offsetHeight", { value: 4000 });
    const scrollTo = vi.fn();
    scroller.scrollTo = scrollTo as typeof scroller.scrollTo;
    // y = 50 in a 200-high frame, bottom-left origin: three quarters of the way down.
    view.rerender(
      <PreviewPane doc={IMAGE} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} revealedCitation={{ page: 1, rects: [{ x: 10, y: 50, width: 96, height: 12 }], nonce: 2 }} />,
    );
    await waitFor(() => expect(scrollTo).toHaveBeenCalled());
    expect((scrollTo.mock.calls[0]![0] as ScrollToOptions).top!).toBeGreaterThan(2000);
  });

  it("shows the reloaded file, not the bitmap the WebView cached (D5)", () => {
    const view = mount();
    const src = () => view.container.querySelector<HTMLImageElement>("img.preview-image")!.getAttribute("src");
    expect(src()).toBe("asset:///scan.png?v=s1");
    view.rerender(<PreviewPane doc={{ ...IMAGE, stamp: "s2" }} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} />);
    expect(src()).toBe("asset:///scan.png?v=s2");
  });

  it("offers Ask and Mark on selected OCR words (v32)", () => {
    const box = { left: 0, top: 0, width: 200, height: 200 };
    selection.current = { text: "Revenue fell", x: 50, y: 40, rect: box, rects: [box], page: 1, pageBox: box };
    const view = mount();
    selection.current = null;
    const labels = [...view.container.querySelectorAll(".selection-actions button")].map((b) => b.textContent);
    expect(labels).toEqual(["preview.askAboutSelection", "marks.markSelection"]);
  });

  it("hides the bar while its passage is out of sight, and Escape lets the selection go (53.0)", () => {
    const at = (top: number) => ({ text: "Revenue fell", x: 50, y: top, rect: { left: 0, top, width: 90, height: 20 }, rects: [], page: 1, pageBox: { left: 0, top: 0, width: 200, height: 200 } });
    const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600 } as DOMRect);
    const shown = (top: number) => {
      const view = mount();
      selection.current = at(top);
      view.rerender(<PreviewPane doc={IMAGE} page={1} onPageChange={() => {}} onAskAboutSelection={() => {}} />);
      const { visibility } = view.container.querySelector<HTMLElement>(".selection-actions")!.style;
      view.unmount();
      selection.current = null;
      return visibility !== "hidden";
    };
    expect([-400, 200, 900].map(shown)).toEqual([false, true, false]);
    selection.current = at(200);
    mount();
    selection.clear.mockClear();
    const field = document.body.appendChild(document.createElement("input"));
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    field.remove();
    expect(selection.clear).not.toHaveBeenCalled();
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(selection.clear).toHaveBeenCalledTimes(1);
    selection.current = null;
    box.mockRestore();
  });

  it("offers Ask and Mark for a boxed region of an image (v32)", async () => {
    const view = mount();
    const box = { left: 0, top: 0, width: 200, height: 200 } as DOMRect;
    act(() => region.onRegion!({ left: 10, top: 40, width: 96, height: 12 } as DOMRect, box));
    await waitFor(() => expect(view.getByText("marks.markSelection")).toBeTruthy());
    const labels = [...view.container.querySelectorAll(".selection-actions button")].map((b) => b.textContent);
    expect(labels).toEqual(["preview.askAboutSelection", "marks.markSelection"]);
  });

  it("leaves Escape to a field or a dialog above the page while boxing a region (v31.2)", () => {
    mount();
    act(() => (toolbar.props!.onToggleRegionMode as () => void)());
    expect(toolbar.props!.regionMode).toBe(true);
    const field = document.body.appendChild(document.createElement("input"));
    const dialogSaw = vi.fn();
    document.addEventListener("keydown", dialogSaw, true);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    document.removeEventListener("keydown", dialogSaw, true);
    field.remove();
    expect(dialogSaw).toHaveBeenCalled();
    expect(toolbar.props!.regionMode).toBe(true);
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(toolbar.props!.regionMode).toBe(false);
  });
});
