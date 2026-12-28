import { describe, expect, it } from "vitest";
import type { PageText } from "./types";
import { searchDocumentPages } from "./document-search";

const pages = (...texts: string[]): PageText[] =>
  texts.map((text, i) => ({ page: i + 1, text }));

describe("searchDocumentPages", () => {
  it("returns empty for a blank query", () => {
    expect(searchDocumentPages(pages("hello world"), "  ")).toEqual([]);
  });

  it("finds case-insensitive matches with correct page/index", () => {
    const hits = searchDocumentPages(pages("The Quick brown FOX"), "fox");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ page: 1, index: 16, match: "FOX" });
  });

  it("finds multiple matches on a page", () => {
    const hits = searchDocumentPages(pages("aa aa aa"), "aa");
    expect(hits).toHaveLength(3);
    expect(hits.map((h) => h.index)).toEqual([0, 3, 6]);
  });

  it("respects the limit", () => {
    const hits = searchDocumentPages(pages("x x x x x x x x"), "x", 3);
    expect(hits).toHaveLength(3);
  });

  it("keeps snippet indices aligned across capital dotted I (length-changing lowercase)", () => {
    // "İ".toLowerCase() expands to two UTF-16 units; without an index map the
    // slice would be shifted by one.
    const text = "İstanbul"; // İstanbul
    const hits = searchDocumentPages(pages(text), "stanbul");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.index).toBe(1);
    expect(hits[0]!.match).toBe("stanbul");
  });

  it("matches across NFC/NFD normalization forms", () => {
    const composed = "caf\u00e9"; // café with precomposed é (U+00E9)
    const decomposed = "cafe\u0301"; // café with combining acute accent (U+0301)
    expect(composed).not.toBe(decomposed);
    // Query composed, text decomposed
    expect(searchDocumentPages(pages(decomposed), composed)).toHaveLength(1);
    // Query decomposed, text composed
    expect(searchDocumentPages(pages(composed), decomposed)).toHaveLength(1);
  });

  it("cuts an excerpt between words, and says that it was cut (52.0)", () => {
    const words = "international organisations acknowledged responsibilities ".repeat(6);
    const [hit] = searchDocumentPages([{ page: 1, text: `${words}needle ${words}` } as never], "needle");
    const excerpt = hit!.snippet.replace(/^…|…$/g, "");
    expect(hit!.snippet).toMatch(/^….*…$/);
    for (const w of excerpt.split(" ")) expect(`${words}needle`.split(" ")).toContain(w);
  });

  it("produces an ellipsis prefix when the snippet does not start at 0", () => {
    const text = "0123456789".repeat(20) + "needle tail";
    const hits = searchDocumentPages(pages(text), "needle");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.snippet.startsWith("…")).toBe(true);
  });

  it("has no ellipsis prefix when the match is near the start", () => {
    const hits = searchDocumentPages(pages("needle at the front"), "needle");
    expect(hits[0]!.snippet.startsWith("…")).toBe(false);
  });

  it("supports CJK search", () => {
    const hits = searchDocumentPages(pages("这是一个测试文档，测试搜索功能"), "测试");
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ page: 1, match: "测试" });
  });

  it("searches across multiple pages", () => {
    const hits = searchDocumentPages(pages("alpha", "beta target", "target again"), "target");
    expect(hits.map((h) => h.page)).toEqual([2, 3]);
  });
});

describe("a hyphen before a new word (48.0)", () => {
  it("finds the word after it, and still joins a word cut at a line's end", () => {
    expect(searchDocumentPages(pages("Section A- Payment terms"), "payment")).toHaveLength(1);
    expect(searchDocumentPages(pages("the de- fendant said"), "defendant")).toHaveLength(1);
    expect(searchDocumentPages(pages("the DE-\nFENDANT said"), "defendant")).toHaveLength(1);
  });
});

describe("how many there are (56.0)", () => {
  it("counts every match past the ones it lists, and says which each is", () => {
    const tally = { total: 0 };
    const doc = pages("AI ".repeat(300), "maintain AI", "AI ".repeat(50));
    const hits = searchDocumentPages(doc, "ai", 20, false, 40, tally);
    expect(hits).toHaveLength(20);
    expect(tally.total).toBe(300 + 3 + 50);
    expect(hits.at(-1)!.page).toBe(3);
    expect(hits.filter((h) => h.page === 2).map((h) => h.nth)).toEqual([301, 302, 303]);
    // Counted by the same rule as found, and not at all for a caller that does not ask.
    searchDocumentPages(doc, "ai", 20, true, 40, tally);
    expect(tally.total).toBe(351);
    expect(searchDocumentPages(doc, "ai", 20)[0]).not.toHaveProperty("nth");
  });

  it("counts a word on every line of a long book without holding the reader up", () => {
    const book = pages(...Array.from({ length: 1000 }, () => "the terms of the contract and the parties ".repeat(60)));
    const tally = { total: 0 };
    searchDocumentPages(book, "warm the cache", 200, false, 40, tally);
    const t0 = performance.now();
    searchDocumentPages(book, "the", 200, false, 40, tally);
    expect(tally.total).toBe(180_000);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
