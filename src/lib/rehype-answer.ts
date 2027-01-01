import type { Element, ElementContent, Root, RootContent } from "hast";

const isElement = (node: RootContent | ElementContent | undefined): node is Element => node?.type === "element";

function textOf(node: ElementContent): string {
  return node.type === "text" ? node.value : isElement(node) ? node.children.map(textOf).join("") : "";
}

/** A number and nothing else: currency, sign, separators and percent, no letters (a date, a name, a phrase). */
const isNumber = (text: string) => text.length <= 24 && /^[¥$€£₩]?\s*-?\d[\d,._\s]*\s*%?$/.test(text);

const cellsOf = (row: Element) => row.children.filter((c): c is Element => isElement(c) && (c.tagName === "td" || c.tagName === "th"));

/**
 * A table's column of numbers stands right-aligned under its heading (60.0). Decided by the column, since CSS cannot
 * tell one: cell by cell, the numbers moved right and left their heading, and any "n/a" among them, behind.
 */
export function rehypeNumberColumns() {
  const walk = (node: Root | Element) => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (child.tagName !== "table") {
        walk(child);
        continue;
      }
      const rows = child.children.filter(isElement).flatMap((part) => part.children.filter(isElement).map(cellsOf));
      const body = rows.slice(1);
      rows[0]?.forEach((_, i) => {
        const said = body.map((row) => (row[i] ? textOf(row[i]).trim() : "")).filter((text) => text && !/^[-–—]$/.test(text));
        if (said.length === 0 || !said.every(isNumber)) return;
        for (const row of rows) if (row[i]) row[i].properties = { ...row[i].properties, className: ["md-num"] };
      });
    }
  };
  return walk;
}

/** Nothing is written into these; what ends in one has no caret until the next words. */
const CLOSED = new Set(["pre", "code", "a", "img", "hr", "br", "input", "svg", "span"]);

/** The caret where the words end (60.0): after the block that holds them, it dropped to a line of its own under a list or a table. */
export function rehypeCaret() {
  return (tree: Root) => {
    let end: Root | Element = tree;
    for (;;) {
      // A row has all its cells from the start: the words are in the last that has any.
      const inRow: boolean = end.type === "element" && end.tagName === "tr";
      const last: RootContent | undefined = ([...end.children] as RootContent[])
        .reverse()
        .find((c) => (c.type === "text" || inRow ? textOf(c as ElementContent).trim() !== "" : true));
      if (!isElement(last) || CLOSED.has(last.tagName)) break;
      end = last;
    }
    end.children.push({ type: "element", tagName: "span", properties: { className: ["markdown-stream-caret"], ariaHidden: "true" }, children: [] });
  };
}
