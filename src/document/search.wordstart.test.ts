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
    expect(searchForAgent(pages, "AI", 10).map((h) => h.page)).toEqual([1, 2]);
  });
});
