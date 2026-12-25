import { describe, expect, it } from "vitest";
import { joinBrokenWords, splitQuote, withQuote } from "./quoted-draft";

describe("the passage over a question (52.0)", () => {
  it("goes in and comes out as it was, a table's lines included", () => {
    for (const quote of ["one line", "a | b\n1 | 2", "> itself quoted"]) {
      expect(splitQuote(withQuote(quote, "Why?\n\nAnd how?"))).toEqual({ quote, rest: "Why?\n\nAnd how?" });
    }
    expect(splitQuote(withQuote("only this", ""))).toEqual({ quote: "only this", rest: "" });
  });

  it("keeps a space being typed, and leaves a question without one alone", () => {
    expect(splitQuote(withQuote("q", "why ")).rest).toBe("why ");
    expect(splitQuote("is 3 > 2?")).toEqual({ quote: null, rest: "is 3 > 2?" });
    expect(withQuote(null, "why")).toBe("why");
  });

  it("survives the trim before sending when nothing was asked", () => {
    expect(splitQuote(withQuote("only this", "").trim())).toEqual({ quote: "only this", rest: "" });
  });

  it("puts a word broken at a line's end together, and no other hyphen", () => {
    expect(joinBrokenWords("it con- verged within")).toBe("it converged within");
    expect(joinBrokenWords("con\u2010\nverged")).toBe("converged");
    expect(joinBrokenWords("pre- and post-war, a well-known range 3 - 5")).toBe("pre- and post-war, a well-known range 3 - 5");
  });
});
