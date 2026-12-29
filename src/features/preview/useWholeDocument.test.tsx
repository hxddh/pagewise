// @vitest-environment jsdom
/** Select All and Copy on the page are the whole document, not the pages the window holds (57.0). */
import { useRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { docCache } from "../../lib/doc-cache";
import type { LoadedDocument } from "../../lib/types";
import { useWholeDocument } from "./useWholeDocument";

const PATH = "/paper.pdf";
const said = vi.fn();

function Page() {
  const ref = useRef<HTMLDivElement>(null);
  useWholeDocument(ref, PATH, said);
  return (
    <>
      <div ref={ref} className="pdf-scroller" tabIndex={0}>
        <div className="pdf-scroller-column">
          <div className="pdf-page-slot" data-page={3}>
            <div className="pdf-text-layer">Page three</div>
            <span className="pdf-page-number">3</span>
          </div>
        </div>
      </div>
      <textarea aria-label="ask" />
      <div className="chat-column">
        <p>An answer</p>
      </div>
    </>
  );
}

function open(pages: Array<{ page: number; text: string }>) {
  docCache.set({ path: PATH, name: "paper.pdf", kind: "pdf", totalPages: pages.length, pages } as LoadedDocument);
  return render(<Page />);
}

/** Ctrl+A where the focus is; whether the page took it. */
const selectAll = () => {
  const e = new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return e.defaultPrevented;
};

/** What a Copy puts on the clipboard, or null when the webview is left to copy. */
const copy = () => {
  const setData = vi.fn();
  const e = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData } });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return e.defaultPrevented ? (setData.mock.calls[0] as [string, string])[1] : null;
};

beforeEach(() => said.mockClear());
afterEach(() => {
  cleanup();
  document.getSelection()?.removeAllRanges();
  docCache.remove(PATH);
});

describe("Select All on the page (57.0)", () => {
  it("copies every page in order, without the page numbers or the markup", () => {
    const view = open([
      { page: 2, text: "|a|b|\n|---|---|\n|1|2|" },
      { page: 1, text: "# Title\n\nFirst **page**" },
      { page: 3, text: "Page three" },
    ]);
    view.container.querySelector<HTMLElement>(".pdf-scroller")!.focus();
    expect(selectAll()).toBe(true);
    expect(copy()).toBe("Title\n\nFirst page\n\na b\n1 2\n\nPage three");
    expect(said).not.toHaveBeenCalled();
  });

  it("answers the Edit menu's too, which reaches the page as a selectstart on the body", () => {
    open([{ page: 1, text: "One" }]);
    const e = new Event("selectstart", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(copy()).toBe("One");
  });

  it("copies what has been read, and says how many pages have no text", () => {
    open([{ page: 1, text: "One" }, { page: 2, text: "" }, { page: 3, text: " " }]);
    selectAll();
    expect(copy()).toBe("One");
    expect(said).toHaveBeenCalledWith(2);
  });

  it("takes in the pages a scroll brings, and lets go when another selection is made", async () => {
    const view = open([{ page: 1, text: "One" }]);
    const column = view.container.querySelector(".pdf-scroller-column")!;
    selectAll();
    await act(async () => void column.append(document.createElement("div")));
    const range = document.getSelection()!.getRangeAt(0);
    expect(range.endOffset).toBe(2);
    document.getSelection()!.selectAllChildren(view.container.querySelector(".pdf-text-layer")!);
    document.dispatchEvent(new Event("selectionchange"));
    expect(copy()).toBeNull();
  });

  it("leaves a text field and the assistant their own", () => {
    const view = open([{ page: 1, text: "One" }]);
    view.getByLabelText("ask").focus();
    expect(selectAll()).toBe(false);
    view.getByLabelText("ask").blur();
    view.getByText("An answer").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(selectAll()).toBe(false);
    expect(copy()).toBeNull();
  });

  it("is the page's again when the keyboard goes back to it from the assistant", () => {
    const view = open([{ page: 1, text: "One" }]);
    view.getByText("An answer").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    view.container.querySelector<HTMLElement>(".pdf-scroller")!.focus();
    expect(selectAll()).toBe(true);
    expect(copy()).toBe("One");
  });

  it("does not hold up a document of several hundred pages", () => {
    const text = `## Heading\n\n${"A sentence with **emphasis** and a [link](https://x.y). ".repeat(60)}`;
    open(Array.from({ length: 800 }, (_, i) => ({ page: i + 1, text })));
    selectAll();
    const from = performance.now();
    expect(copy()!.length).toBeGreaterThan(1_000_000);
    expect(performance.now() - from).toBeLessThan(1500);
  });
});
