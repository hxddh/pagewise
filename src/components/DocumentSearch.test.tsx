// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (k: string) => k, locale: "en" }),
}));

const { DocumentSearch } = await import("./DocumentSearch");
const { SearchScopeProvider } = await import("./SearchScope");
const { docCache } = await import("../lib/doc-cache");
const { OPEN_DOC_SEARCH_EVENT } = await import("../lib/events");
import type { LoadedDocument } from "../lib/types";

// These are the Mac chords (⌘F, ⌘G); since 45.0 only ⌘ makes them there, and Ctrl elsewhere.
beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
});

const doc = {
  path: "/docs/report.pdf",
  name: "report.pdf",
  kind: "pdf",
  totalPages: 3,
  stamp: "s1",
  pages: [
    { page: 1, text: "alpha beta gamma — a sentence about the risk section", source: "native" },
    { page: 2, text: "a second page of ordinary prose, long enough to be indexed", source: "native" },
  ],
} as LoadedDocument;

const messages = [
  {
    id: "m1",
    role: "user",
    parts: [{ type: "text", text: "what does the alpha section say about risk?" }],
  },
  {
    id: "m2",
    role: "assistant",
    parts: [{ type: "text", text: "The beta paragraph repeats it." }],
  },
] as UIMessage[];

function setup() {
  const onJumpToPage = vi.fn();
  const gotoMessage = vi.fn();
  const view = render(
    <SearchScopeProvider value={{ messages, gotoMessage }}>
      <DocumentSearch doc={doc} onJumpToPage={onJumpToPage} />
    </SearchScopeProvider>,
  );
  return { view, onJumpToPage, gotoMessage };
}

async function openAndSearch(query: string) {
  const { view, onJumpToPage, gotoMessage } = setup();
  window.dispatchEvent(new CustomEvent(OPEN_DOC_SEARCH_EVENT));
  const input = await view.findByPlaceholderText("preview.searchPlaceholder");
  fireEvent.change(input, { target: { value: query } });
  return { view, onJumpToPage, gotoMessage };
}

afterEach(() => {
  cleanup();
  docCache.remove(doc.path);
});

describe("DocumentSearch — one search, two sections (⌘F)", () => {
  it("returns document hits and conversation matches from one query", async () => {
    docCache.set(doc);
    const { view } = await openAndSearch("alpha");

    await vi.waitFor(() => expect(view.getByText("preview.searchDocHeading")).toBeTruthy());
    expect(view.getByText("preview.searchConversationHeading")).toBeTruthy();
    // One document hit (page 1) and one conversation match (the question).
    expect(view.getByText("preview.pageHit")).toBeTruthy();
  });

  it("jumps to the page from the document half", async () => {
    docCache.set(doc);
    const { view, onJumpToPage } = await openAndSearch("risk");

    await vi.waitFor(() => expect(view.getByText("preview.searchDocHeading")).toBeTruthy());
    const hit = await view.findByRole("button", { name: /preview\.pageHit/ });
    fireEvent.click(hit);
    expect(onJumpToPage).toHaveBeenCalledWith(1, "risk");
  });

  it("points the conversation half at the turn", async () => {
    docCache.set(doc);
    const { view, gotoMessage } = await openAndSearch("repeats");

    await vi.waitFor(() => expect(view.getByText("preview.searchConversationHeading")).toBeTruthy());
    const row = await view.findByRole("button", { name: /repeats/ });
    fireEvent.click(row);
    expect(gotoMessage).toHaveBeenCalledWith("m2");
  });

  it("says no matches for the conversation when the document has none either", async () => {
    docCache.set(doc);
    const { view } = await openAndSearch("zebra");

    await vi.waitFor(() => expect(view.getByText("preview.searchDocHeading")).toBeTruthy());
    expect(view.getAllByText("preview.noMatches")).toHaveLength(2);
  });
});

it("says how many there are, not how many it lists (56.0)", async () => {
  docCache.set({ ...doc, pages: [{ page: 1, text: "alpha ".repeat(500), source: "native" }] } as LoadedDocument);
  await openAndSearch("alpha");
  await vi.waitFor(() => expect(document.querySelector(".doc-search-step-count")?.textContent).toBe("1 / 500"));
});

describe("opened with words to look for (24.0)", () => {
  it("opens holding the query a red citation chip sent", async () => {
    docCache.set(doc);
    const { view } = setup();
    const { requestOpenDocSearch } = await import("../lib/events");
    requestOpenDocSearch("alpha beta");
    const input = (await view.findByPlaceholderText("preview.searchPlaceholder")) as HTMLInputElement;
    expect(input.value).toBe("alpha beta");
    await vi.waitFor(() => expect(view.getByText("preview.pageHit")).toBeTruthy());
  });
});

describe("DocumentSearch while pages are read in the background (v31 R-11)", () => {
  it("keeps the reader on their hit when a newly read page adds matches", async () => {
    // jsdom does not lay out, so it has no scrollIntoView.
    Element.prototype.scrollIntoView ??= () => {};
    const withRisk = {
      ...doc,
      pages: [doc.pages[0]!, { page: 2, text: "a second page that also covers the risk register in detail", source: "native" as const }],
    };
    docCache.set(withRisk);
    const { view, onJumpToPage } = await openAndSearch("risk");
    await vi.waitFor(() => expect(view.getAllByText("preview.pageHit").length).toBe(2));
    const input = view.getByPlaceholderText("preview.searchPlaceholder");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(2, "risk");

    // OCR reads page 3, which also mentions risk: the search runs again.
    docCache.upsertPageText(doc.path, 3, "the third page, read by OCR, lists the risk owners", "ocr");
    await vi.waitFor(() => expect(view.getAllByText("preview.pageHit").length).toBe(3));
    expect(onJumpToPage).toHaveBeenCalledTimes(1);
    // Enter goes on from page 2, not back to page 1.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(3, "risk");
  });
});

describe("stepping after the bar is dismissed (v31.1)", () => {
  it("Cmd+G and Shift+Cmd+G go on through the hits Escape left lit", async () => {
    Element.prototype.scrollIntoView ??= () => {};
    const withRisk = {
      ...doc,
      pages: [doc.pages[0]!, { page: 2, text: "a second page that also covers the risk register in detail", source: "native" as const }],
    };
    docCache.set(withRisk);
    const { view, onJumpToPage } = await openAndSearch("risk");
    await vi.waitFor(() => expect(view.getAllByText("preview.pageHit").length).toBe(2));
    const input = view.getByPlaceholderText("preview.searchPlaceholder");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onJumpToPage).toHaveBeenLastCalledWith(2, "risk");
    fireEvent.keyDown(input, { key: "Escape" });
    await vi.waitFor(() => expect(view.queryByPlaceholderText("preview.searchPlaceholder")).toBeNull());
    fireEvent.keyDown(window, { key: "g", metaKey: true });
    expect(onJumpToPage).toHaveBeenLastCalledWith(1, "risk");
    fireEvent.keyDown(window, { key: "g", metaKey: true, shiftKey: true });
    expect(onJumpToPage).toHaveBeenLastCalledWith(2, "risk");
  });

  it("does nothing once the search is closed and cleared", async () => {
    docCache.set(doc);
    const { view, onJumpToPage } = await openAndSearch("risk");
    await vi.waitFor(() => expect(view.getByText("preview.pageHit")).toBeTruthy());
    fireEvent.click(view.getByLabelText("preview.closeSearch"));
    fireEvent.keyDown(window, { key: "g", metaKey: true });
    expect(onJumpToPage).not.toHaveBeenCalled();
  });
});

describe("⌘F with a selection (P6)", () => {
  const press = (picked: string) => {
    vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => picked } as Selection);
    fireEvent.keyDown(window, { key: "f", metaKey: true });
  };
  afterEach(() => vi.restoreAllMocks());

  it("looks for a short single-line selection", async () => {
    const { view } = setup();
    press(" beta paragraph ");
    expect(((await view.findByPlaceholderText("preview.searchPlaceholder")) as HTMLInputElement).value).toBe("beta paragraph");
  });

  it("is not Control+F on a Mac, which moves the caret there", () => {
    const { view } = setup();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(view.queryByPlaceholderText("preview.searchPlaceholder")).toBeNull();
  });

  it("leaves a long or multi-line selection out of it", async () => {
    const { view } = setup();
    press("first line\nsecond line");
    expect(((await view.findByPlaceholderText("preview.searchPlaceholder")) as HTMLInputElement).value).toBe("");
  });
});
