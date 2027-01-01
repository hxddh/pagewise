// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/pdf", () => ({ clearPageBitmapCache: () => {} }));
vi.mock("../../lib/preferences", () => ({ loadPreferences: async () => ({ previewQuality: "crisp" }) }));

import { usePdfViewer } from "./usePdfViewer";
import type { LoadedDocument } from "../../lib/types";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const doc = (path: string): LoadedDocument => ({ path, name: path, kind: "pdf", totalPages: 5, pages: [] });

describe("B19: the viewer (16.0)", () => {
  it("opens a document at its saved zoom and defaults a brand-new document to fit-width (40.0)", () => {
    const a = doc("/a.pdf");
    const b = doc("/b.pdf");
    const { result, rerender } = renderHook((p: { d: LoadedDocument }) => usePdfViewer({ doc: p.d, page: 1, onPageChange: () => {} }), {
      initialProps: { d: a },
    });
    act(() => result.current.handleZoomChange(1.5));
    expect(result.current.zoom).toBe(1.5);
    rerender({ d: b });
    expect(result.current.zoom).toBe("fit-width");
    rerender({ d: a });
    expect(result.current.zoom).toBe(1.5);
  });

  it("does not turn the page for an arrow key something else already handled", () => {
    const onPageChange = vi.fn();
    renderHook(() => usePdfViewer({ doc: doc("/a.pdf"), page: 2, onPageChange }));
    const handle = document.createElement("div");
    document.body.appendChild(handle);
    handle.addEventListener("keydown", (e) => e.preventDefault());
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    handle.remove();
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it("goes to the ends on Ctrl+Home and Ctrl+End, and on a Mac's ⌘↑ and ⌘↓ (54.0)", () => {
    const onPageChange = vi.fn();
    renderHook(() => usePdfViewer({ doc: doc("/a.pdf"), page: 3, onPageChange }));
    const press = (init: KeyboardEventInit, on: EventTarget = window) => {
      onPageChange.mockClear();
      act(() => void on.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true })));
      return onPageChange.mock.calls[0]?.[0];
    };
    expect(press({ key: "End", ctrlKey: true })).toBe(5);
    expect(press({ key: "Home", ctrlKey: true })).toBe(1);
    expect(press({ key: "ArrowDown", metaKey: true })).toBe(5);
    expect(press({ key: "ArrowUp", metaKey: true })).toBe(1);
    // The conversation has ends of its own.
    const chat = document.body.appendChild(document.createElement("div"));
    chat.className = "chat-column";
    expect(press({ key: "Home", ctrlKey: true }, chat)).toBeUndefined();
    chat.remove();
  });

  it("zooms a standalone image on the same chord as a PDF (v31.1)", () => {
    const image: LoadedDocument = { path: "/a.png", name: "a.png", kind: "image", totalPages: 1, pages: [] };
    const { result } = renderHook(() => usePdfViewer({ doc: image, page: 1, onPageChange: () => {} }));
    act(() => result.current.handleZoomChange(1));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "=", ctrlKey: true, cancelable: true }));
    });
    expect(result.current.zoom).toBe(1.1);
  });
});

describe("zoom per document (39.0 / 40.0)", () => {
  const press = (init: KeyboardEventInit) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { ...init, cancelable: true }));
    });
  type P = { d: LoadedDocument };
  const mount = (d: LoadedDocument) =>
    renderHook((p: P) => usePdfViewer({ doc: p.d, page: 1, onPageChange: () => {} }), { initialProps: { d } });

  it("remembers each document's zoom by identity, isolates new documents, and preserves zoom across hot-reload", () => {
    const deck: LoadedDocument = { ...doc("/deck.pdf"), identity: "id-deck" };
    const book: LoadedDocument = { ...doc("/book.pdf"), identity: "id-book" };
    const { result, rerender } = mount(deck);
    act(() => result.current.handleZoomChange("fit-page"));
    rerender({ d: book });
    // A document never opened before starts at fit-width, not the slide deck's fit-page.
    expect(result.current.zoom).toBe("fit-width");
    act(() => result.current.handleZoomChange(1.25));
    rerender({ d: deck });
    expect(result.current.zoom).toBe("fit-page");
    // Moved or renamed, the same content keeps its zoom.
    rerender({ d: { ...book, path: "/moved/book.pdf" } });
    expect(result.current.zoom).toBe(1.25);
    // Recompiled in place (new content identity, same path) keeps its zoom too.
    rerender({ d: { ...book, identity: "id-book-v2" } });
    expect(result.current.zoom).toBe(1.25);
  });

  it("reads a stored Comfortable as fit-width", () => {
    localStorage.setItem("pagewise.zoom", "comfortable");
    const { result } = mount(doc("/a.pdf"));
    expect(result.current.zoom).toBe("fit-width");
  });

  it("⌘0 resets to fit-width every time — pressing it twice does not undo it", () => {
    const { result } = mount(doc("/a.pdf"));
    act(() => result.current.handleZoomChange(1.5));
    press({ key: "0", ctrlKey: true });
    expect(result.current.zoom).toBe("fit-width");
    press({ key: "0", ctrlKey: true });
    expect(result.current.zoom).toBe("fit-width");
    // ⌘8 (Comfortable) is gone; ⌘9 fits the page.
    press({ key: "8", ctrlKey: true });
    expect(result.current.zoom).toBe("fit-width");
    press({ key: "9", ctrlKey: true });
    expect(result.current.zoom).toBe("fit-page");
  });
});

describe("Space reads on (v34)", () => {
  function mountWithScroller() {
    const { result } = renderHook(() => usePdfViewer({ doc: doc("/a.pdf"), page: 1, onPageChange: () => {} }));
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { value: 800 });
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy as never;
    document.body.appendChild(scroller);
    act(() => result.current.bindScroller(scroller as HTMLDivElement));
    return { scroller, scrollBy };
  }
  const press = (init: KeyboardEventInit, target: EventTarget = window) => {
    const e = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    return e;
  };

  it("Space scrolls a screen down and Shift+Space a screen up", () => {
    const { scroller, scrollBy } = mountWithScroller();
    expect(press({ key: " " }).defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 736, behavior: "auto" });
    press({ key: " ", shiftKey: true });
    expect(scrollBy).toHaveBeenLastCalledWith({ top: -736, behavior: "auto" });
    scroller.remove();
  });

  it("leaves Space to a focused button, and to a field", () => {
    const { scroller, scrollBy } = mountWithScroller();
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    expect(press({ key: " " }, button).defaultPrevented).toBe(false);
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    press({ key: " " }, input);
    expect(scrollBy).not.toHaveBeenCalled();
    button.remove();
    input.remove();
    scroller.remove();
  });
});

describe("the way back from places on one page (51.0, Codex on #265)", () => {
  it("returns to each place in turn, and keeps one step for the same place", () => {
    const restored: number[] = [];
    const { result } = renderHook(() =>
      usePdfViewer({ doc: doc("/a.pdf"), page: 1, onPageChange: () => {}, onRestorePlace: (p) => restored.push(p.topFraction) }),
    );
    const scroller = document.createElement("div");
    scroller.innerHTML = '<div class="pdf-page-slot" data-page="1"></div>';
    Object.defineProperty(scroller.firstElementChild!, "offsetHeight", { value: 1000 });
    act(() => result.current.bindScroller(scroller as HTMLDivElement));
    const jumpFrom = (top: number) => {
      scroller.scrollTop = top;
      act(() => result.current.recordJumpFromCurrent(1, true));
    };
    jumpFrom(100);
    jumpFrom(100);
    jumpFrom(500);
    scroller.scrollTop = 800;
    act(() => void result.current.goBack());
    act(() => void result.current.goBack());
    expect(restored).toEqual([0.5, 0.1]);
    expect(result.current.canGoBack).toBe(false);
  });

  it("is a line of the page before when the counter was already on this one (60.0)", () => {
    const restored: { page: number; topFraction: number }[] = [];
    const { result } = renderHook(() => usePdfViewer({ doc: doc("/a.pdf"), page: 2, onPageChange: () => {}, onRestorePlace: (p) => restored.push(p) }));
    const scroller = document.createElement("div");
    scroller.innerHTML = '<div class="pdf-page-slot" data-page="2"></div>';
    Object.defineProperty(scroller.firstElementChild!, "offsetHeight", { value: 1000 });
    Object.defineProperty(scroller.firstElementChild!, "offsetTop", { value: 1020 });
    act(() => result.current.bindScroller(scroller as HTMLDivElement));
    scroller.scrollTop = 720;
    act(() => result.current.recordJumpFromCurrent(3));
    act(() => void result.current.goBack());
    expect(restored).toEqual([{ page: 2, topFraction: -0.3 }]);
  });
});

describe("reading by the keyboard (53.0)", () => {
  function mount(page = 3) {
    const onPageChange = vi.fn();
    const { result } = renderHook(() => usePdfViewer({ doc: doc("/a.pdf"), page, onPageChange }));
    const scroller = document.body.appendChild(document.createElement("div"));
    scroller.tabIndex = 0;
    Object.defineProperty(scroller, "clientHeight", { value: 800 });
    const scrollBy = vi.fn();
    scroller.scrollBy = scrollBy as never;
    act(() => result.current.bindScroller(scroller as HTMLDivElement));
    return { result, scroller, scrollBy, onPageChange };
  }
  const press = (key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    act(() => void target.dispatchEvent(e));
    return e;
  };
  afterEach(() => document.body.replaceChildren());

  it.each([
    ["fit-page", 4, 2],
    ["two-page", 5, 1],
  ] as const)("in %s a screen is a whole page or pair", (zoom, next, prev) => {
    const { result, scrollBy, onPageChange } = mount();
    act(() => result.current.handleZoomChange(zoom));
    for (const key of [" ", "PageDown", "j"]) {
      press(key);
      expect(onPageChange).toHaveBeenLastCalledWith(next);
    }
    press(" ", document.body, { shiftKey: true });
    expect(onPageChange).toHaveBeenLastCalledWith(prev);
    for (const key of ["PageUp", "k"]) press(key);
    expect(onPageChange).toHaveBeenLastCalledWith(prev);
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("goes on with the caret in the box over the page: its page keys and the zoom (56.0)", () => {
    const { result, scrollBy } = mount();
    const bar = document.body.appendChild(document.createElement("form"));
    bar.className = "margin-ask-bar";
    const field = bar.appendChild(document.createElement("textarea"));
    act(() => result.current.handleZoomChange(1));
    expect(press("PageDown", field).defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    expect(press("=", field, { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(result.current.zoom).toBe(1.1);
    for (const key of ["z", "Home", "End"]) expect(press(key, field, { ctrlKey: true }).defaultPrevented, key).toBe(false);
  });

  it("a page too tall for the view is still read by the screenful", () => {
    const { result, scroller, scrollBy, onPageChange } = mount();
    scroller.innerHTML = '<div class="pdf-page-slot" data-page="3"></div>';
    Object.defineProperty(scroller.firstChild, "offsetHeight", { value: 1200 });
    act(() => result.current.handleZoomChange("two-page"));
    press("PageDown");
    expect(scrollBy).toHaveBeenCalledWith({ top: 736, behavior: "auto" });
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it("the up and down arrows scroll the page from anywhere but a control that has its own", () => {
    const { scroller, scrollBy } = mount();
    expect(press("ArrowDown").defaultPrevented).toBe(true);
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 40, behavior: "auto" });
    const button = document.body.appendChild(document.createElement("button"));
    button.focus();
    press("ArrowUp", button);
    expect(scrollBy).toHaveBeenLastCalledWith({ top: -40, behavior: "auto" });
    scrollBy.mockClear();
    const menu = document.body.appendChild(document.createElement("div"));
    menu.setAttribute("role", "menu");
    menu.tabIndex = -1;
    const field = document.body.appendChild(document.createElement("textarea"));
    // The page itself, once focused, is scrolled by the browser.
    for (const el of [menu, field, scroller]) {
      el.focus();
      expect(press("ArrowDown", el).defaultPrevented).toBe(false);
    }
    expect(scrollBy).not.toHaveBeenCalled();
  });

  it("marks the page as focused only for a reader who came by Tab", () => {
    const { result, scroller } = mount();
    press("PageDown");
    act(() => result.current.focusPreview());
    expect(document.activeElement).toBe(scroller);
    expect(scroller.hasAttribute("data-tabbed")).toBe(false);
    scroller.blur();
    press("Tab");
    act(() => scroller.focus());
    expect(scroller.hasAttribute("data-tabbed")).toBe(true);
    const button = document.body.appendChild(document.createElement("button"));
    act(() => button.focus());
    expect(scroller.hasAttribute("data-tabbed")).toBe(false);
  });
});
