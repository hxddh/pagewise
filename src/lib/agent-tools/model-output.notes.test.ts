import { describe, expect, it } from "vitest";
import { pagesInRenderedRead, renderReadText, textOfRenderedRead } from "./model-output";

// 47.0: "Your marks (left with show): <JSON>" was the one note line the parsers
// kept as page text, so its JSON went into compaction summaries and page sizes.
describe("a rendered read's note lines are not page text", () => {
  const rendered = renderReadText({
    pages: [{ page: 3, text: "The fee is 5%." }],
    assistantMarks: [{ id: "m1", quote: "fee", color: "yellow" }],
    marks: [{ quote: "term" }],
  });

  it("renders the line", () => {
    expect(rendered).toContain("Your marks (left with show): ");
  });

  it("textOfRenderedRead leaves it out", () => {
    expect(textOfRenderedRead(rendered)).toBe("The fee is 5%.");
  });

  it("pagesInRenderedRead counts the page text alone", () => {
    expect(pagesInRenderedRead(rendered)).toEqual([{ page: 3, chars: "The fee is 5%.".length }]);
  });
});
