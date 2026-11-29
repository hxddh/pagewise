import { afterEach, describe, expect, it } from "vitest";
import { docCache, hasMarkdownTable } from "./doc-cache";
import type { LoadedDocument } from "./types";

/**
 * Which page text a re-index is allowed to throw away.
 *
 * `reindexDocument` runs when the reader changes their vision model, and it
 * clears page text so the new model can look at those pages again. But it
 * cleared *every* page it was given, and it is given every page in the
 * document — including pages whose text came out of the PDF's own text layer,
 * which no vision model produced and none can improve.
 *
 * That text is free: it is re-extracted on every open. Clearing it turns those
 * pages into pages with no usable text, and a page with no usable text is
 * exactly what the indexer sends to vision — so changing the vision model
 * billed a scan for every text page in the document.
 *
 * `PageText.source` exists to tell the two apart. Its own comment says so:
 * "Vision text was paid for per page; native text is free to recompute on
 * every open."
 */

const PATH = "/tmp/reindex.pdf";

function load(pages: LoadedDocument["pages"]): void {
  docCache.set({
    path: PATH,
    name: "reindex.pdf",
    kind: "pdf",
    totalPages: pages.length,
    pages,
  });
}

const textOf = (page: number) =>
  docCache.getPages(PATH).find((p) => p.page === page)?.text ?? "";

afterEach(() => docCache.clear());

describe("invalidateIndexedPageText", () => {
  it("drops what a vision call produced", () => {
    load([{ page: 1, text: "scanned by the old model", source: "vision" }]);
    docCache.invalidateIndexedPageText(PATH, [1]);
    expect(textOf(1)).toBe("");
  });

  it("keeps text the PDF itself provided", () => {
    // Changing the vision model has nothing to say about a page that already
    // has a text layer. Clearing it makes the page look unindexed, and the
    // indexer pays for a scan of a page that never needed one.
    load([{ page: 1, text: "a page with a real text layer", source: "native" }]);
    docCache.invalidateIndexedPageText(PATH, [1]);
    expect(textOf(1)).toBe("a page with a real text layer");
  });

  it("clears only the vision pages of a mixed document", () => {
    load([
      { page: 1, text: "native text", source: "native" },
      { page: 2, text: "vision text", source: "vision" },
      { page: 3, text: "more native text", source: "native" },
    ]);
    docCache.invalidateIndexedPageText(PATH, [1, 2, 3]);
    expect([textOf(1), textOf(2), textOf(3)]).toEqual([
      "native text",
      "",
      "more native text",
    ]);
  });

  it("leaves pages outside the requested set alone", () => {
    load([
      { page: 1, text: "vision one", source: "vision" },
      { page: 2, text: "vision two", source: "vision" },
    ]);
    docCache.invalidateIndexedPageText(PATH, [1]);
    expect(textOf(2)).toBe("vision two");
  });

  it("does nothing to a document it does not hold", () => {
    load([{ page: 1, text: "x", source: "vision" }]);
    expect(() => docCache.invalidateIndexedPageText("/tmp/other.pdf", [1])).not.toThrow();
    expect(textOf(1)).toBe("x");
  });

  it("updates tablePages when Vision or OCR recognizes a Markdown table", () => {
    expect(hasMarkdownTable("| Item | Price |\n| --- | ---: |\n| Unit | $10 |")).toBe(true);
    expect(hasMarkdownTable("Not a | table")).toBe(false);
    load([
      { page: 1, text: "plain prose", source: "native" },
      { page: 2, text: "", source: "native" },
    ]);
    expect(docCache.get(PATH)?.tablePages).toBeUndefined();
    docCache.upsertPageText(PATH, 2, "| Col A | Col B |\n| --- | --- |\n| 1 | 2 |", "vision");
    expect(docCache.get(PATH)?.tablePages).toEqual([2]);
    docCache.invalidateIndexedPageText(PATH, [2]);
    expect(docCache.get(PATH)?.tablePages).toEqual([]);
  });
});

describe("a document recompiled under the same path (v31 R-01)", () => {
  const doc = (stamp: string, pages: LoadedDocument["pages"]): LoadedDocument => ({
    path: "/tmp/paper.pdf",
    name: "paper.pdf",
    kind: "pdf",
    pages,
    totalPages: pages.length,
    stamp,
  });
  const native = (page: number, text: string) => ({ page, text, source: "native" as const });

  it("takes the new snapshot's text, not the longer or older one", () => {
    docCache.set(
      doc("s0", [
        native(1, "We enrolled 40 participants across three clinical sites in total."),
        native(2, "Second page of the first version, long enough to count as usable text."),
        native(3, "Third page that the recompiled version no longer has at all, removed."),
      ]),
    );
    // A hot reload: same path, new stamp, one page fewer, a figure changed.
    docCache.set(
      doc("s1", [
        native(1, "We enrolled 52 participants across three clinical sites in total."),
        native(2, "Second page of the second version, long enough to count as usable."),
      ]),
    );
    const pages = docCache.get("/tmp/paper.pdf")!.pages;
    expect(pages.map((p) => p.page)).toEqual([1, 2]);
    expect(pages[0]!.text).toContain("52 participants");
    expect(pages[1]!.text).toContain("second version");
  });

  it("still merges within one snapshot (vision text landing after open)", () => {
    docCache.set(doc("s2", [native(1, "")]));
    docCache.set(doc("s2", [{ page: 1, text: "Text a vision model read off this scanned page.", source: "vision" }]));
    docCache.set(doc("s2", [native(1, "")]));
    expect(docCache.get("/tmp/paper.pdf")!.pages[0]!.source).toBe("vision");
  });
});
