import type { Element, Root } from "hast";
import { describe, expect, it } from "vitest";
import { rehypeCaret, rehypeNumberColumns } from "./rehype-answer";

const el = (tagName: string, ...children: (Element | string)[]): Element => ({
  type: "element",
  tagName,
  properties: {},
  children: children.map((c) => (typeof c === "string" ? { type: "text", value: c } : c)),
});
const root = (...children: Element[]): Root => ({ type: "root", children });
const table = (...rows: string[][]) =>
  el("table", el("thead", el("tr", ...rows[0]!.map((c) => el("th", c)))), el("tbody", ...rows.slice(1).map((r) => el("tr", ...r.map((c) => el("td", c))))));
const html = (n: Root | Element | { type: string; value?: string }): string =>
  n.type === "text" ? (n as { value: string }).value
  : n.type === "root" ? (n as Root).children.map((c) => html(c as Element)).join("")
  : (n as Element).tagName === "span" ? "|"
  : `<${(n as Element).tagName}${(n as Element).properties.className ? " num" : ""}>${(n as Element).children.map((c) => html(c as Element)).join("")}`;

describe("a table's column of numbers (60.0)", () => {
  it("stands under its heading, whole", () => {
    const tree = root(table(["Item", "Price", "Due"], ["P-200", "4,850.00", "30 days"], ["P-350", "—", "12"], ["P-400", "$7", "1"]));
    rehypeNumberColumns()(tree);
    expect(html(tree)).toBe("<table><thead><tr><th>Item<th num>Price<th>Due<tbody><tr><td>P-200<td num>4,850.00<td>30 days<tr><td>P-350<td num>—<td>12<tr><td>P-400<td num>$7<td>1");
  });
  it("is none with its heading alone", () => {
    const tree = root(table(["2024", "2025"]));
    rehypeNumberColumns()(tree);
    expect(html(tree)).not.toContain("num");
  });
});

describe("the caret of an answer being written (60.0)", () => {
  const caret = (...children: Element[]) => {
    const tree = root(...children);
    rehypeCaret()(tree);
    return html(tree);
  };
  it("is where the words end: in the last bullet, the paragraph, the cell", () => {
    expect(caret(el("p", "one"))).toBe("<p>one|");
    expect(caret(el("ul", el("li", "a"), el("li", "b")))).toBe("<ul><li>a<li>b|");
    expect(caret(el("ol", el("li", el("p", "a"), el("ul", el("li", "b"), "\n"), "\n")))).toContain("<li>b|");
    expect(caret(table(["A", "B", "C"], ["one", "tw", ""]))).toContain("<td>tw|<td>");
  });
  it("is after code and links, not in them", () => {
    expect(caret(el("p", "see ", el("a", "p. 2")))).toBe("<p>see <a>p. 2|");
    expect(caret(el("p", "x"), el("pre", el("code", "y")))).toBe("<p>x<pre><code>y|");
  });
});
