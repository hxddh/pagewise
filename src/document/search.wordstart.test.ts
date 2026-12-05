import { describe, expect, it } from "vitest";
import { searchForAgent } from "./search";

describe("search", () => {
  it("search for 'AI' finds the AI page among pages that merely say 'maintain'/'said'", () => {
    const pages = Array.from({ length: 30 }, (_, i) => ({
      page: i + 1,
      text: i === 24 ? "Section 9. Our AI policy governs generative AI use." : `Page ${i + 1}: the tenant shall maintain the premises, as the landlord said.`,
    }));
    const hits = searchForAgent(pages, "AI", 13); // what the tool calls with default maxResults=12
    expect(hits.map((h) => h.page)).toContain(25);
  });
});

describe("a Latin term right after CJK text", () => {
  it("is at a word start", () => {
    const pages = [{ page: 1, text: "本公司的AI政策要求审核。" }, { page: 2, text: "AI overview" }];
    // Both pages; which first is the ranking's business (38.0).
    expect(searchForAgent(pages, "AI", 10).map((h) => h.page).sort()).toEqual([1, 2]);
  });
});

describe("exact hits in a long document (38.0)", () => {
  const filler = (n: number) => ({ page: n, text: `Page ${n}. The ETag is mentioned here in passing, among many other things that fill a page of prose.` });
  const pages = [
    { page: 1, text: Array.from({ length: 12 }, (_, i) => `8.${i + 1}. Heading ${i}`).join("\n") + "\n8.13. ETag" },
    ...Array.from({ length: 20 }, (_, i) => filler(i + 2)),
    { page: 22, text: "## 8.8.3. ETag\nThe ETag field in a response provides the current entity tag. An ETag is opaque." },
  ];

  it("puts the page whose heading carries the phrase first, and the contents page last", () => {
    const got = searchForAgent(pages, "ETag", 40).map((h) => h.page);
    expect(got[0]).toBe(22);
    expect(new Set(got).has(1)).toBe(true);
    const firstOfEach = [...new Set(got)];
    expect(firstOfEach[firstOfEach.length - 1]).toBe(1);
  });

  it("gives each page its first hit before any page its second", () => {
    const got = searchForAgent(pages, "ETag", 21).map((h) => h.page);
    expect(new Set(got).size).toBe(21);
  });

  it("ranks by a bookmark titled with the phrase, and labels each hit with its section", () => {
    const sections = [{ title: "1. Contents", page: 1 }, { title: "2. Body", page: 2 }, { title: "7. ETag", page: 15 }];
    const got = searchForAgent(pages, "ETag", 5, sections);
    expect(got.find((h) => h.page === 15)?.section).toBe("7. ETag");
    expect(got.slice(0, 2).map((h) => h.page).sort((a, b) => a - b)).toEqual([15, 22]);
  });
});
