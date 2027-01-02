// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));

const searches = vi.fn();
vi.mock("../lib/document-search", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/document-search")>();
  return {
    ...actual,
    searchDocumentPages: (...args: Parameters<typeof actual.searchDocumentPages>) => {
      searches();
      return actual.searchDocumentPages(...args);
    },
  };
});

const { DocumentSearch } = await import("./DocumentSearch");
const { docCache } = await import("../lib/doc-cache");
const { OPEN_DOC_SEARCH_EVENT } = await import("../lib/events");
import type { LoadedDocument } from "../lib/types";

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  Element.prototype.scrollIntoView ??= () => {};
  searches.mockClear();
});

const doc = {
  path: "/docs/contract.pdf",
  name: "contract.pdf",
  kind: "pdf",
  totalPages: 3,
  stamp: "s1",
  pages: [
    { page: 1, text: "The Seller shall avoid any Material Adverse Effect on the business.", source: "native" },
    { page: 2, text: "a second page of ordinary prose, long enough to be indexed by search", source: "native" },
    { page: 3, text: '"Material Adverse Effect" means any event that is materially adverse.', source: "native" },
  ],
} as LoadedDocument;

afterEach(() => {
  cleanup();
  docCache.remove(doc.path);
});

async function openAndSearch(query: string) {
  const onJumpToPage = vi.fn();
  const view = render(<DocumentSearch doc={doc} onJumpToPage={onJumpToPage} />);
  window.dispatchEvent(new CustomEvent(OPEN_DOC_SEARCH_EVENT));
  const input = await view.findByPlaceholderText("preview.searchPlaceholder");
  fireEvent.change(input, { target: { value: query } });
  return { view, input, onJumpToPage };
}

describe("the definition card is reachable by keyboard (v47 review §3.1-9)", () => {
  it("is item 0: Enter goes to the definition, then on to the first use", async () => {
    docCache.set(doc);
    const { view, input, onJumpToPage } = await openAndSearch("Material Adverse Effect");
    await vi.waitFor(() => expect(view.getByText("preview.searchDefinitionHeading")).toBeTruthy());
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(3, "Material Adverse Effect");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(1, "Material Adverse Effect");
  });

  it("arrow keys move from the definition to the hits and back to it", async () => {
    docCache.set(doc);
    const { view, input, onJumpToPage } = await openAndSearch("Material Adverse Effect");
    await vi.waitFor(() => expect(view.getByText("preview.searchDefinitionHeading")).toBeTruthy());
    const definitionRow = () => document.querySelector(".doc-search-definition .doc-search-hit");
    expect(definitionRow()?.className).toContain("active");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(1, "Material Adverse Effect");
    expect(definitionRow()?.className).not.toContain("active");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(3, "Material Adverse Effect");
    expect(definitionRow()?.className).toContain("active");
  });

  it("a clicked hit becomes the place the keyboard moves on from, not the definition (Codex on #254)", async () => {
    docCache.set(doc);
    const { view, input, onJumpToPage } = await openAndSearch("Material Adverse Effect");
    await vi.waitFor(() => expect(view.getByText("preview.searchDefinitionHeading")).toBeTruthy());
    const firstHit = [...document.querySelectorAll(".doc-search-hit")].find((el) => !el.closest(".doc-search-definition"));
    fireEvent.click(firstHit!);
    expect(onJumpToPage).toHaveBeenLastCalledWith(1, "Material Adverse Effect");
    // From the clicked first hit, the next item is the second hit (p3), not the first hit again.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(3, "Material Adverse Effect");
    expect(onJumpToPage).toHaveBeenCalledTimes(2);
  });

  it("a search with no definition starts on its first hit as before", async () => {
    docCache.set(doc);
    const { view, input, onJumpToPage } = await openAndSearch("prose");
    await vi.waitFor(() => expect(view.getByText("preview.pageHit")).toBeTruthy());
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(2, "prose");
  });
});

describe("background reading does not re-run the search per landed page (v47 review §3.3-5)", () => {
  it("coalesces runs while pages land, and the results end complete", async () => {
    docCache.set(doc);
    const { view } = await openAndSearch("ordinary");
    await vi.waitFor(() => expect(view.getAllByText("preview.pageHit")).toHaveLength(1));
    const before = searches.mock.calls.length;
    // Ten pages land, one every 150 ms: before, each one ran the whole search.
    for (let p = 4; p <= 13; p += 1) {
      docCache.upsertPageText(doc.path, p, `page ${p} read by OCR, also ordinary prose`, "ocr");
      await new Promise((r) => setTimeout(r, 150));
    }
    await vi.waitFor(() => expect(view.getAllByText("preview.pageHit")).toHaveLength(11), { timeout: 2000 });
    const runs = searches.mock.calls.length - before;
    expect(runs).toBeGreaterThanOrEqual(1);
    expect(runs).toBeLessThanOrEqual(4);
  });
});

describe("finding from where the reader is (52.0)", () => {
  const search = async (page: number, query: string) => {
    docCache.set(doc);
    const onJumpToPage = vi.fn();
    const onLiveQuery = vi.fn();
    const view = render(<DocumentSearch doc={doc} page={page} onJumpToPage={onJumpToPage} onLiveQuery={onLiveQuery} />);
    window.dispatchEvent(new CustomEvent(OPEN_DOC_SEARCH_EVENT));
    const input = await view.findByPlaceholderText("preview.searchPlaceholder");
    fireEvent.change(input, { target: { value: query } });
    await vi.waitFor(() => expect(document.querySelectorAll(".doc-search-hit").length).toBeGreaterThan(0));
    return { input, onJumpToPage, onLiveQuery };
  };

  it("starts at the first match on this page or after it, and goes round to the first", async () => {
    const { input, onJumpToPage } = await search(2, "adverse");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(3, "adverse");
    cleanup();
    const past = await search(3, "Seller");
    fireEvent.keyDown(past.input, { key: "Enter" });
    expect(past.onJumpToPage).toHaveBeenLastCalledWith(1, "Seller");
  });

  it("lights the words as they are typed, clears the list on the first step, and goes dark with the bar", async () => {
    const { input, onJumpToPage, onLiveQuery } = await search(1, "adverse");
    await vi.waitFor(() => expect(onLiveQuery).toHaveBeenLastCalledWith({ query: "adverse", page: 1, matchOnPage: 0 }));
    expect(onJumpToPage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(document.querySelector(".doc-search-results")).toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    await vi.waitFor(() => expect(onLiveQuery).toHaveBeenLastCalledWith(null));
  });
});

it("leaves nothing of the last words lit once the new ones are nowhere (59.0)", async () => {
  docCache.set(doc);
  const onClearHighlight = vi.fn();
  const view = render(<DocumentSearch doc={doc} onJumpToPage={vi.fn()} onClearHighlight={onClearHighlight} />);
  window.dispatchEvent(new CustomEvent(OPEN_DOC_SEARCH_EVENT));
  const input = await view.findByPlaceholderText("preview.searchPlaceholder");
  fireEvent.change(input, { target: { value: "ordinary prose" } });
  await vi.waitFor(() => expect(searches).toHaveBeenCalledTimes(1));
  expect(onClearHighlight).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "ordinary prosecco" } });
  await vi.waitFor(() => expect(onClearHighlight).toHaveBeenCalledTimes(1));
});
