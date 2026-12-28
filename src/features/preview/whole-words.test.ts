// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cutWord, wholeWords } from "./whole-words";
import type { AskSelection } from "./useAskSelection";

const box = (left: number, width: number, top = 10) => ({ left, top, width, height: 12 });

describe("a word cut by the selection's end (56.0)", () => {
  it("is found on both sides of the cut", () => {
    expect(cutWord("Payment is due", 1)).toEqual({ before: 1, after: 6 });
    expect(cutWord("the Buyer’s Order", 6)).toEqual({ before: 2, after: 5 });
    expect(cutWord("of 1,250.50 pounds", 6)).toEqual({ before: 3, after: 5 });
  });
  it("is not there between words, or in Chinese", () => {
    for (const at of [0, 7, 8, 14]) expect(cutWord("Payment is due", at)).toEqual({ before: 0, after: 0 });
    expect(cutWord("供方应当交付", 3)).toEqual({ before: 0, after: 0 });
  });
});

describe("what is kept of a selection (56.0)", () => {
  afterEach(() => vi.restoreAllMocks());
  const sel = (text: string, patch: Partial<AskSelection> = {}): AskSelection => {
    const pageBox = { left: 0, top: 0, width: 600, height: 800 };
    return { text, x: 0, y: 0, rect: box(107, 100), rects: [box(107, 100)], page: 1, pageBox, ...patch };
  };
  // Seven pixels a letter, from 100.
  const layer = (text: string, from: number, to: number) => {
    document.body.innerHTML = `<span>${text}</span>`;
    const node = document.querySelector("span")!.firstChild!;
    Range.prototype.getBoundingClientRect = function (this: Range) {
      return box(100 + this.startOffset * 7, (this.endOffset - this.startOffset) * 7) as DOMRect;
    };
    const r = document.createRange();
    r.setStart(node, from);
    r.setEnd(node, to);
    const live = window.getSelection()!;
    live.removeAllRanges();
    live.addRange(r);
    return live;
  };

  it("is whole words, and so is what is drawn", () => {
    const kept = wholeWords(sel("ayment is du", { rects: [box(107, 84)] }), layer("Payment is due", 1, 13));
    expect(kept.text).toBe("Payment is due");
    expect(kept.pages![0]!.rects).toEqual([box(100, 98)]);
  });

  it("is the first page's word and the last page's, over a page break", () => {
    const pageBox = { left: 0, top: 0, width: 600, height: 800 };
    const pages = [
      { page: 1, pageBox, rects: [box(107, 40)], text: "ayment" },
      { page: 2, pageBox, rects: [box(107, 84)], text: "is du" },
    ];
    const kept = wholeWords(sel("ayment is du", { pages }), layer("Payment is due", 1, 13));
    expect(kept.pages!.map((p) => p.text)).toEqual(["Payment", "is due"]);
  });

  it("is the selection itself when no word was cut", () => {
    const own = sel("Payment is");
    expect(wholeWords(own, layer("Payment is due", 0, 10))).toBe(own);
    expect(wholeWords(own, null)).toBe(own);
    // Another selection by now: its words are not this one's.
    expect(wholeWords(own, layer("Payment is due", 1, 13))).toBe(own);
  });
});
