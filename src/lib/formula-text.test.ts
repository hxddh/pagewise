import { describe, expect, it } from "vitest";
import { dollarFormulas, hideOpenFormula } from "./formula-text";

describe("formulas as text", () => {
  it("leaves the app in the form Markdown editors read", () => {
    expect(dollarFormulas("so \\( x^2 \\) and\n\\[\na = b\n\\]\nend")).toBe("so $x^2$ and\n$$\na = b\n$$\nend");
    expect(dollarFormulas("`\\(x\\)` costs $5")).toBe("`\\(x\\)` costs $5");
    expect(dollarFormulas("```\n\\[x\\]\n``` \\(y\\)")).toBe("```\n\\[x\\]\n``` $y$");
    expect(dollarFormulas("an open \\( only")).toBe("an open \\( only");
  });

  it.each([
    ["The rate \\( \\rho = 1", "The rate "],
    ["as\n\\[\n\\frac{a", "as\n"],
    ["as $$\\frac{a}{b}$$ and $$x", "as $$\\frac{a}{b}$$ and "],
    ["done \\(x\\) and more", "done \\(x\\) and more"],
    ["matrix $$a \\\\ b$$ end", "matrix $$a \\\\ b$$ end"],
    ["stray \\( here\n\nnext paragraph", "stray \\( here\n\nnext paragraph"],
    ["code `$$` stays", "code `$$` stays"],
    ["it costs $5", "it costs $5"],
  ])("streams %j as %j", (text, shown) => expect(hideOpenFormula(text)).toBe(shown));

  it("gives a stray opener's text back rather than hold the rest of the answer", () => {
    const text = `a $$ ${"word ".repeat(400)}`;
    expect(hideOpenFormula(text)).toBe(text);
  });
});
