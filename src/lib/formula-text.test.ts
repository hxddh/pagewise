import { describe, expect, it } from "vitest";
import { dollarFormulas, hideOpenFormula } from "./formula-text";

describe("formulas as text", () => {
  it("leaves the app in the form Markdown editors read", () => {
    expect(dollarFormulas("so \\( x^2 \\) and\n\\[\na = b\n\\]\nend")).toBe("so $x^2$ and\n$$\na = b\n$$\nend");
    expect(dollarFormulas("`\\(x\\)` costs $5")).toBe("`\\(x\\)` costs $5");
    expect(dollarFormulas("```\n\\[x\\]\n```\n\\(y\\)")).toBe("```\n\\[x\\]\n```\n$y$");
    expect(dollarFormulas("an open \\( only")).toBe("an open \\( only");
  });

  it("converts inside lists, quotes and tables, and across lines", () => {
    expect(dollarFormulas("- a \\(x\\)\n\n> \\[\n> y\n> \\]\n\n| a |\n|---|\n| \\(z\\) |")).toBe(
      "- a $x$\n\n> $$\n> y\n> $$\n\n| a |\n|---|\n| $z$ |",
    );
  });

  it.each([
    "~~~python\nr\"\\(literal\\)\"\n~~~",
    "````md\n```\n\\(a\\)\n```\n\\(b\\)\n````",
    "- in a list:\n  ~~~\n  \\[x\\]\n  ~~~",
    "~~~\nstill being written \\(x\\)",
    "    pattern = r\"\\(literal\\)\"",
    "`over two\nlines \\(x\\)`",
    "``a ` \\(x\\)``",
  ])("leaves code as it is: %j", (code) => {
    expect(dollarFormulas(code)).toBe(code);
    if (!code.includes("still")) expect(dollarFormulas(`${code}\n\n\\(y\\)`)).toBe(`${code}\n\n$y$`);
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
