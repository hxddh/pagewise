// @vitest-environment jsdom
/** The assistant over the page in a narrow window (55.0). */
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const reader = vi.hoisted(() => ({ focus: vi.fn() }));
vi.mock("../lib/preview-actions", () => ({ focusReader: reader.focus }));

import { useOverlaidPanel } from "./useOverlaidPanel";

const wide = window.innerWidth;
const size = (width: number) => {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  window.dispatchEvent(new Event("resize"));
};
const close = vi.fn();
const mount = (open = true) => renderHook(({ path, open }) => useOverlaidPanel(path, open, close), { initialProps: { path: "/a.pdf", open } });
const put = (html: string) => {
  document.body.insertAdjacentHTML("beforeend", html);
  return document.body.lastElementChild!.querySelector("textarea, input") ?? document.body.lastElementChild!;
};

beforeEach(() => {
  close.mockClear();
  reader.focus.mockClear();
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  size(wide);
});

it("lies over the page under 920, where the two do not fit, and beside it from there", () => {
  size(920);
  const { result } = mount();
  expect(result.current).toBe(false);
  act(() => size(919));
  expect(result.current).toBe(true);
  // Narrowing the window is not asking for it to go.
  expect(close).not.toHaveBeenCalled();
});

it("leaves a document just opened its page", () => {
  size(800);
  const { rerender } = mount(false);
  expect(close).toHaveBeenCalledTimes(1);
  rerender({ path: "/a.pdf", open: true });
  expect(close).toHaveBeenCalledTimes(1);
  rerender({ path: "/b.pdf", open: true });
  expect(close).toHaveBeenCalledTimes(2);
  size(1200);
  rerender({ path: "/c.pdf", open: true });
  expect(close).toHaveBeenCalledTimes(2);
});

it("goes on Escape, from the page or the question, and the keyboard goes to the page", () => {
  size(800);
  mount();
  close.mockClear();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
  expect(reader.focus).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(put('<form class="composer"><textarea></textarea></form>'), { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(2);
});

it("leaves Escape to what has it first: another field, a menu, a selection, a panel beside the page", () => {
  size(800);
  mount();
  close.mockClear();
  fireEvent.keyDown(put('<div class="doc-search"><input></div>'), { key: "Escape" });
  for (const above of ["<div data-radix-popper-content-wrapper></div>", '<div class="selection-actions"></div>']) {
    const el = put(above);
    fireEvent.keyDown(document.body, { key: "Escape" });
    el.remove();
  }
  act(() => size(1200));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(close).not.toHaveBeenCalled();
});
