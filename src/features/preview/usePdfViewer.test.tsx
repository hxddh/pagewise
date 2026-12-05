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
  it("opens at the saved zoom, and a newly opened document too", () => {
    localStorage.setItem("pagewise.zoom", "1.5");
    const { result, rerender } = renderHook((p: { d: LoadedDocument }) => usePdfViewer({ doc: p.d, page: 1, onPageChange: () => {} }), {
      initialProps: { d: doc("/a.pdf") },
    });
    expect(result.current.zoom).toBe(1.5);
    rerender({ d: doc("/b.pdf") });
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

  it("zooms a standalone image on the same chord as a PDF (v31.1)", () => {
    localStorage.setItem("pagewise.zoom", "1");
    const image: LoadedDocument = { path: "/a.png", name: "a.png", kind: "image", totalPages: 1, pages: [] };
    const { result } = renderHook(() => usePdfViewer({ doc: image, page: 1, onPageChange: () => {} }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "=", ctrlKey: true, cancelable: true }));
    });
    expect(result.current.zoom).toBe(1.1);
  });
});

describe("zoom per document (39.0)", () => {
  const press = (init: KeyboardEventInit) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { ...init, cancelable: true }));
    });
  type P = { d: LoadedDocument };
  const mount = (d: LoadedDocument) =>
    renderHook((p: P) => usePdfViewer({ doc: p.d, page: 1, onPageChange: () => {} }), { initialProps: { d } });

  it("remembers each document's zoom, by identity, and falls back to the last chosen", () => {
    const deck: LoadedDocument = { ...doc("/deck.pdf"), identity: "id-deck" };
    const book: LoadedDocument = { ...doc("/book.pdf"), identity: "id-book" };
    const { result, rerender } = mount(deck);
    act(() => result.current.handleZoomChange("fit-page"));
    rerender({ d: book });
    // A document never opened before starts at the last zoom chosen anywhere.
    expect(result.current.zoom).toBe("fit-page");
    act(() => result.current.handleZoomChange(1.25));
    rerender({ d: deck });
    expect(result.current.zoom).toBe("fit-page");
    // Moved or renamed, the same content keeps its zoom.
    rerender({ d: { ...book, path: "/moved/book.pdf" } });
    expect(result.current.zoom).toBe(1.25);
  });

  it("reads a stored Comfortable as fit-width", () => {
    localStorage.setItem("pagewise.zoom", "comfortable");
    const { result } = mount(doc("/a.pdf"));
    expect(result.current.zoom).toBe("fit-width");
  });

  it("⌘0 resets to fit-width every time — pressing it twice does not undo it", () => {
    localStorage.setItem("pagewise.zoom", "1.5");
    const { result } = mount(doc("/a.pdf"));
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
