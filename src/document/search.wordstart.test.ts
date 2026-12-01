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
