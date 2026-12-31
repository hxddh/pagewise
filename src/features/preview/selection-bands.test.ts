// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { drawSelectionBands } from "./selection-bands";

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
/** Where each run stands: a page of two columns, and the page after it. */
const at = new Map<string, DOMRect>();
Range.prototype.getClientRects = function (this: Range) {
  const r = at.get(this.startContainer.textContent ?? "");
  return (r ? [r] : []) as unknown as DOMRectList;
};

function pages(...list: Array<Array<[string, DOMRect]>>): HTMLElement {
  const scroller = document.body.appendChild(document.createElement("div"));
  list.forEach((runs, i) => {
    const clip = scroller.appendChild(document.createElement("div"));
    clip.className = "pdf-page-clip";
    clip.getBoundingClientRect = () => box(100, 1000 * i, 500, 1000);
    const layer = clip.appendChild(document.createElement("div"));
    layer.className = "pdf-text-layer";
    for (const [text, rect] of runs) {
      layer.appendChild(document.createElement("span")).textContent = text;
      at.set(text, rect);
    }
  });
  return scroller;
}
const drawn = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>(".pdf-selection > div")].map((e) => [e.style.left, e.style.top, e.style.width, e.style.height].map(parseFloat));

afterEach(() => {
  window.getSelection()!.removeAllRanges();
  document.body.replaceChildren();
});

it("draws one band a line, never over the gap between columns, each page's in the page (59.0)", () => {
  const scroller = pages(
    [["The cap", box(150, 100, 60, 20)], ["of this", box(214, 98, 60, 24)], ["Second column", box(350, 100, 100, 20)]],
    [["Next page", box(150, 1100, 100, 20)]],
  );
  const copied = scroller.textContent;
  const range = document.createRange();
  range.selectNodeContents(scroller);
  window.getSelection()!.addRange(range);
  drawSelectionBands(scroller);
  const [one, two] = scroller.children as unknown as [Element, Element];
  // One height for the words of a line, and in parts of the page: a zoom takes it along.
  expect(drawn(one)).toEqual([[10, 9.8, 24.8, 2.4], [50, 10, 20, 2]]);
  expect(drawn(two)).toEqual([[10, 10, 20, 2]]);
  expect(window.getSelection()!.toString()).toBe(copied);

  window.getSelection()!.removeAllRanges();
  drawSelectionBands(scroller);
  expect(scroller.querySelector(".pdf-selection")).toBeNull();
});

it("draws the part on the page of a selection that ends outside it", () => {
  const scroller = pages([["Before", box(150, 100, 60, 20)], ["After", box(150, 130, 60, 20)]]);
  const outside = document.body.appendChild(document.createElement("p"));
  outside.textContent = "An answer";
  window.getSelection()!.setBaseAndExtent(scroller.querySelectorAll("span")[1]!.firstChild!, 0, outside.firstChild!, 4);
  drawSelectionBands(scroller);
  expect(drawn(scroller)).toEqual([[10, 13, 12, 2]]);
});
