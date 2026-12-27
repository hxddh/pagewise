// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../lib/pdf", () => ({ getPageGeometry: async () => ({}) }));
vi.mock("../../lib/finding-anchors", () => ({ pageRuns: async () => ({ items: [] }) }));
const found = vi.hoisted(() => ({ left: 0.1 }));
vi.mock("./search-highlight", () => ({
  highlightOccurrences: () => [{ occurrence: 0, box: { left: found.left, top: 0.5, width: 0.1, height: 0.01 } }],
}));
const { SearchHighlight } = await import("./SearchHighlight");

afterEach(cleanup);

it("moves its box onto the word when the page's words are laid out, and does not jump there again (54.0)", async () => {
  const onFocusBox = vi.fn();
  const props = { path: "/a.pdf", page: 1, query: "fee", onFocusBox };
  const { container, rerender } = render(<SearchHighlight {...props} />);
  const left = () => container.querySelector<HTMLElement>(".search-highlight-focus")?.style.left;
  await waitFor(() => expect(left()).toBe("10%"));
  await waitFor(() => expect(onFocusBox).toHaveBeenCalledOnce());
  found.left = 0.2;
  rerender(<SearchHighlight {...props} textLayerActive />);
  await waitFor(() => expect(left()).toBe("20%"));
  expect(onFocusBox).toHaveBeenCalledOnce();
  // Another step to it does go there.
  rerender(<SearchHighlight {...props} textLayerActive onFocusBox={() => onFocusBox()} />);
  expect(onFocusBox).toHaveBeenCalledTimes(2);
});
