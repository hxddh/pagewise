// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { lineRects } from "./useAskSelection";

/**
 * A selection across a page break (v31.2): the browser's rects for the whole range also hold every
 * element wholly inside it — the next page's canvas, a mark layer, the page number. Only the words count.
 */
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

// jsdom has no layout: stand in for the browser's per-range client rects.
afterEach(() => delete (Range.prototype as Partial<Range>).getClientRects);

describe("lineRects across a page break", () => {
  it("keeps the selected words' boxes, not a page-sized canvas, a layer or the page number", () => {
    document.body.innerHTML = `
      <div class="pdf-page-slot" data-page="1"><canvas></canvas><div class="pdf-text-layer"><span data-top="448">Final words here.</span></div>
        <div class="pdf-mark-layer"></div><span class="pdf-page-number">1</span></div>
      <div class="pdf-page-slot" data-page="2"><canvas></canvas><div class="pdf-text-layer"><span data-top="568">First line</span></div></div>`;
    const [a, b] = [...document.querySelectorAll(".pdf-text-layer span")].map((s) => s.firstChild as Text);
    const range = document.createRange();
    range.setStart(a!, 0);
    range.setEnd(b!, 5);
    Range.prototype.getClientRects = function (this: Range) {
      const node = this.startContainer;
      if (node.nodeType === Node.TEXT_NODE && node === this.endContainer) {
        return [rect(68, Number((node.parentElement as HTMLElement).dataset.top), 90, 14)] as unknown as DOMRectList;
      }
      // The whole range: the words, plus the next page's canvas, page 1's mark layer and page number.
      return [rect(68, 448, 90, 14), rect(28, 8, 400, 500), rect(422, 515, 6, 11), rect(28, 528, 400, 500), rect(68, 568, 30, 14)] as unknown as DOMRectList;
    };
    const rects = lineRects(range, rect(0, 0, 1, 1));
    expect(rects.map((r) => r.top)).toEqual([448, 568]);
    expect(rects.every((r) => r.height === 14)).toBe(true);
  });
});
