import { describe, expect, it } from "vitest";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { readsAsFormula, remarkMath } from "./remark-math";

interface N { type: string; value?: string; children?: N[]; data?: { hProperties?: { dataDisplay?: string } } }
const parse = (md: string) => unified().use(remarkParse).use(remarkGfm).use(remarkMath as never).parse(md) as unknown as N;
const all = (n: N): N[] => [n, ...(n.children ?? []).flatMap(all)];
const maths = (md: string) => all(parse(md)).filter((n) => n.type === "math").map((n) => n.value);

describe("formulas in an answer", () => {
  it.each([
    ["inline \\( \\rho = 1/64 \\), then", ["\\rho = 1/64"]],
    ["\\[ a_1 * b * c_1 \\]", ["a_1 * b * c_1"]],
    ["so $O(\\log n)$ and $x$", ["O(\\log n)", "x"]],
    ["$$\\frac{a}{b}$$ 〔p2 \"q\"〕.", ["\\frac{a}{b}"]],
    ["As:\n\\[\nx\n= y\n- z\n\\]\nend", ["x\n= y\n- z"]],
    ["$$\n\\begin{aligned}\na &= b \\\\\n\nc &= d\n\\end{aligned}\n$$", ["\\begin{aligned}\na &= b \\\\\n\nc &= d\n\\end{aligned}"]],
    ["- one\n  \\[\n  x^2\n  \\]\n- two", ["x^2"]],
    ["> \\[\n> x^2\n> \\]", ["x^2"]],
    ["let \\(n\\), 令\\(x\\)，\\(AB\\), \\(α\\), \\[\\text{Total Fee} = 3\\]", ["n", "x", "AB", "α", "\\text{Total Fee} = 3"]],
    ["\\(ℝ\\), \\(𝑥\\), \\(x²\\), \\(x′\\), \\(1, …, n\\), \\[∑ aᵢ\\], \\(a ≤ b\\)", ["ℝ", "𝑥", "x²", "x′", "1, …, n", "∑ aᵢ", "a ≤ b"]],
    ["\\[5 - 3\\], \\[1 - 2 - 3\\], \\[3.5\\], \\[5/2\\]", ["5 - 3", "1 - 2 - 3", "3.5", "5/2"]],
    ["$|0|$, $|1-2|$, $(5)$, $(a+b)$, $(2n+1)$", ["|0|", "|1-2|", "(5)", "(a+b)", "(2n+1)"]],
    ["\\(max(a, b)\\), \\(rate/2\\), \\(n!\\), \\(f(x)\\), \\(-5\\), \\(10\\%\\), \\[a, b\\]", ["max(a, b)", "rate/2", "n!", "f(x)", "-5", "10\\%", "a, b"]],
    ["\\(log n\\), \\(ABCD\\), \\(xyz\\), \\(rate\\), \\[min x\\]", ["log n", "ABCD", "xyz", "rate", "min x"]],
    ["\\(km/h\\) and \\(5\\)", ["km/h", "5"]],
    ["| a | b |\n|---|---|\n| \\(x^2\\) | $y_1$ |", ["x^2", "y_1"]],
  ])("reads %j", (md, want) => expect(maths(md)).toEqual(want));

  it.each([
    "It costs $5 and $6.",
    "From US$1.2M to US$3M, up $4 to $9 a share.",
    "between $100 and $200, i.e. $a lot$",
    "a \\$5 note and \\$6",
    "`\\(x\\)` and `$x^2$`",
    "```\n$$x$$\n```",
    "revenue $m and cost $m",
    "an open \\( that never closes",
    "\\[ open\n\nnext paragraph",
    "金额为 $100，折合 $90。",
    "\\[not a link\\](x)".slice(0, 3),
    "Parties: \\[Company Name\\] and \\[●\\], \\[DATE\\], \\[Name(s)\\], \\[DD/MM/YYYY\\], \\[sic\\].",
    "甲方：\\[公司名称\\]，乙方\\(卖方\\)，\\(the Buyer\\)",
    "\\[Company Name\\]",
    "as shown \\[5\\] and \\[5, 7\\], \\[5-7, 12\\], \\[ \\]",
    "Section 3\\(a\\) and 3\\(a\\)\\(ii\\) apply",
    "Loss per share $(0.15)/$(0.10), ranged $(12)-$(15) million",
  ])("leaves %j alone", (md) => expect(maths(md)).toEqual([]));

  it("keeps the text after an unclosed opener", () => {
    expect(JSON.stringify(parse("\\[ open\n\nnext **bold**"))).toContain("bold");
  });

  it("holds amounts apart from formulas", () => {
    for (const s of ["5", "1.2M", "5 + 3", "100–200", "a lot", " x", "x ", "", "合计"]) expect(readsAsFormula(s), s).toBe(false);
    for (const s of ["x", "n + 1", "O(n)", "x^2", "5^2", "\\alpha"]) expect(readsAsFormula(s), s).toBe(true);
  });
});
