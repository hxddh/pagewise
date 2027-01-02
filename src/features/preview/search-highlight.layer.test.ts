// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteSpans } from "../../lib/letter-places";
import type { PageGeometry } from "../../lib/pdf";
import { highlightOccurrences, joinRuns, layerBoxesForRange, onTheirLines, quoteBoxes } from "./search-highlight";

const items = (...texts: string[]) => texts.map((text, i) => ({ text, rect: { x: 0, y: 700 - i * 20, width: 100, height: 12 } }));

/** A page 1000 × 1000; each span is a line down, and its characters are 10px wide. */
function layerOf(...lines: string[][]) {
  document.body.innerHTML = `<div class="pdf-page-slot"><div class="pdf-text-layer">${lines.map((l, i) => l.map((s) => `<span data-line="${i}">${s}</span>`).join("")).join("")}</div></div>`;
  document.querySelector(".pdf-page-slot")!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 }) as DOMRect;
  return document.querySelector<HTMLElement>(".pdf-text-layer")!;
}

beforeEach(() => {
  Range.prototype.getBoundingClientRect = function (this: Range) {
    const span = this.startContainer.parentElement!;
    const xOf = (node: Node, offset: number) => {
      const at = node.parentElement!;
      let x = offset * 10;
      for (let s = at.previousElementSibling as HTMLElement | null; s && s.dataset.line === at.dataset.line; s = s.previousElementSibling as HTMLElement | null) x += s.textContent!.length * 10;
      return x;
    };
    const left = xOf(this.startContainer, this.startOffset);
    return { left, top: Number(span.dataset.line) * 100, width: xOf(this.endContainer, this.endOffset) - left, height: 12 } as DOMRect;
  };
});
afterEach(() => {
  delete (Range.prototype as Partial<Range>).getBoundingClientRect;
  vi.restoreAllMocks();
});

it("a search hit is boxed on the word once the page's words are laid out (54.0)", () => {
  const geometry = { viewportWidth: 1000, viewportHeight: 1000, toViewportPoint: (x: number, y: number) => [x, 1000 - y], view: [0, 0, 1000, 1000] } as unknown as PageGeometry;
  const runs = items("illicit fee, late fee");
  const layer = layerOf(["illicit fee, late fee"]);
  expect(highlightOccurrences(runs, "fee", geometry, layer).map((o) => [o.occurrence, o.box.left])).toEqual([[0, 0.08], [1, 0.18]]);
  // Before that the estimate stands.
  expect(highlightOccurrences(runs, "fee", geometry)).toHaveLength(2);
});

it("on a justified line the hit and the citation are boxed on their letters, not where the even spread has them (60.0)", () => {
  const geometry = { viewportWidth: 1000, viewportHeight: 1000, toViewportPoint: (x: number, y: number) => [x, 1000 - y], view: [0, 0, 1000, 1000] } as unknown as PageGeometry;
  const layer = layerOf(["late fee"]);
  layer.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 1000);
  const item = { str: "late fee", dir: "ltr", transform: [12, 0, 0, 12, 0, 988], width: 200, height: 12, fontName: "f", hasEOL: true, at: [0, 500, 1000, 1500, 2000, 8500, 9000, 9500, 10000] };
  noteSpans([layer.querySelector("span")!], { items: [item], styles: {}, lang: null }, { width: 1000, height: 1000, rotation: 0, convertToViewportPoint: (x: number, y: number) => [x, 1000 - y] } as never);
  const run = { text: "late fee", rect: { x: 0, y: 988, width: 200, height: 12 } };
  const [hit] = highlightOccurrences([run], "fee", geometry, layer);
  const [quote] = quoteBoxes([{ ...run.rect, part: { text: run.text, from: 5, to: 8 } }], geometry, layer);
  for (const box of [hit!.box, quote!]) expect([box.left, box.width]).toEqual([0.17, 0.03]);
});

describe("a written reference is boxed by the page's own words (53.0)", () => {
  const boxesOf = (layer: HTMLElement, texts: string[], phrase: string, nth = 0) => {
    const { joined } = joinRuns(items(...texts));
    let from = joined.indexOf(phrase);
    for (let i = 0; i < nth; i += 1) from = joined.indexOf(phrase, from + 1);
    return layerBoxesForRange(layer, joined, from, from + phrase.length);
  };

  it("finds the same occurrence, one box for words set as several spans", () => {
    const line = "Section 2 and Section 2 again";
    const layer = layerOf(["Section 2 and Sec", "tion ", "2 again"]);
    expect(boxesOf(layer, [line], "Section 2", 1)).toEqual([{ left: 0.14, top: 0, width: 0.09, height: 0.012 }]);
  });

  it("boxes each line of one that wraps", () => {
    const layer = layerOf(["see Section"], ["12 here"]);
    expect(boxesOf(layer, ["see Section", "12 here"], "Section\n12")).toEqual([
      { left: 0.04, top: 0, width: 0.07, height: 0.012 },
      { left: 0, top: 0.1, width: 0.02, height: 0.012 },
    ]);
  });

  it("leaves it to the estimate when the layer does not read as the runs do", () => {
    expect(boxesOf(layerOf(["§ 2 applies"]), ["Section 2 applies"], "Section 2")).toBeNull();
  });
});

describe("a followed citation lights its words (55.0)", () => {
  const geometry = { viewportWidth: 1000, viewportHeight: 1000, toViewportPoint: (x: number, y: number) => [x, 1000 - y], view: [0, 0, 1000, 1000] } as unknown as PageGeometry;
  /** Run `line` of a page whose characters are 10 wide, where `layerOf` sets it. */
  const rectOf = (text: string, line: number, words: string) => {
    const from = text.indexOf(words);
    return { x: 0, y: 1000 - line * 100 - 12, width: text.length * 10, height: 12, part: { text, from, to: from + words.length } };
  };

  it("measured on the page, of the same words elsewhere those on its own line", () => {
    const text = "within thirty days of receipt";
    const layer = layerOf(["thirty days before"], [text]);
    const [box] = quoteBoxes([rectOf(text, 1, "thirty days")], geometry, layer);
    expect(box!.left).toBeCloseTo(0.07);
    expect(box!.width).toBeCloseTo(0.11);
    expect(box!.top).toBeCloseTo(0.1);
  });

  it("over several spans, and with a ligature the layer spells out", () => {
    const text = "the o\ufb03cer signs it";
    const [box] = quoteBoxes([rectOf(text, 0, "o\ufb03cer signs")], geometry, layerOf(["the off", "icer si", "gns it"]));
    expect([box!.left, box!.width]).toEqual([0.04, 0.13]);
  });

  it("by estimate before the words are laid out, with no letter cut off", () => {
    const text = "within thirty days of receipt";
    const [box] = quoteBoxes([rectOf(text, 1, "thirty days")], geometry);
    expect(box!.left).toBeLessThanOrEqual(0.07);
    expect(box!.left).toBeGreaterThan(0.04);
    expect(box!.left + box!.width).toBeGreaterThanOrEqual(0.18);
    expect(box!.width).toBeLessThan(0.15);
  });

  it("the whole run where the quote's place in it is not known", () => {
    const { part: _part, ...rect } = rectOf("within thirty days of receipt", 1, "thirty");
    const [box] = quoteBoxes([rect], geometry, layerOf(["x"], ["within thirty days of receipt"]));
    expect([box!.left, box!.width]).toEqual([0, 0.29]);
  });
});

it("a cited passage is as tall as its line, and not as one of another size or a turned one (61.0)", () => {
  const layer = layerOf(["the line"], ["turned"]);
  const place = (i: number, x: number, y: number, w: number, h: number) => (layer.querySelectorAll("span")[i]!.getBoundingClientRect = () => new DOMRect(x, y, w, h));
  place(0, 0, 100, 400, 20);
  place(1, 500, 0, 12, 400);
  const run = { left: 0.1, top: 0.101, width: 0.1, height: 0.014 };
  expect(onTheirLines([run], layer)).toEqual([{ ...run, top: 0.1, height: 0.02 }]);
  for (const other of [{ ...run, height: 0.05, top: 0.09 }, { ...run, left: 0.5, width: 0.01 }, { ...run, top: 0.6 }]) expect(onTheirLines([other], layer)).toEqual([other]);
  expect(onTheirLines([run], null)).toEqual([run]);
});
