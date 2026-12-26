// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { highlightTerms } from "./DocumentSearch";

describe("search results mark the words (16.0)", () => {
  it("wraps each searched word, whatever its case", () => {
    const { container } = render(<p>{highlightTerms("Revenue fell; revenue rose", "revenue")}</p>);
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["Revenue", "revenue"]);
  });

  it("marks the phrase as typed, and its words alone only where the phrase is not (54.0)", () => {
    const marks = (snippet: string, query: string) =>
      [...render(<p>{highlightTerms(snippet, query)}</p>).container.querySelectorAll("mark")].map((m) => m.textContent);
    expect(marks("at 4 percent a year above a base rate", "percent a year")).toEqual(["percent a year"]);
    expect(marks("a yearly rate, charged at par", "a rate")).toEqual(["a", "rate"]);
    expect(marks("early termination", "term")).toEqual(["term"]);
    expect(marks("合同违约金按日计算", "违约金 计算")).toEqual(["违约金", "计算"]);
  });

  it("treats the query as text, not a pattern", () => {
    const { container } = render(<p>{highlightTerms("a (b) c", "(b)")}</p>);
    expect(container.querySelector("mark")?.textContent).toBe("(b)");
  });
});
