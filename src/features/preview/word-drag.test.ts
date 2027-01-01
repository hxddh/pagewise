// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteSpans } from "../../lib/letter-places";
import { wordRects } from "./useAskSelection";
import { clickMarkUnder, edgeSpeed, runAt, watchWordDrags, withColumns } from "./word-drag";

/** Two columns of 12px lines, 20px apart: 0–200 and 240–440. The first is indented, the sixth is short. */
const line = (l: number, r: number, i: number) => ({ l, r, t: i * 20, b: i * 20 + 12 });
const boxes = [
  line(20, 200, 0), line(0, 200, 1), line(0, 200, 2), line(0, 200, 3), line(0, 200, 4), line(0, 60, 5),
  line(240, 440, 0), line(240, 440, 1), line(240, 440, 2), line(240, 440, 3), line(240, 440, 4), line(240, 440, 5), line(240, 440, 6), line(240, 440, 7), line(240, 440, 8),
];
const runs = withColumns(boxes);
const at = (x: number, y: number, from: number | null = null) => runAt(runs, x, y, from === null ? null : runs[from]!);

describe("the words a point means (52.0)", () => {
  it("on the words, those words", () => {
    expect(at(100, 25)).toBe(1);
    expect(at(300, 25)).toBe(7);
  });
  it("in an indent or beside the page, that line", () => {
    expect(at(6, 6)).toBe(0);
    expect(at(-30, 46)).toBe(2);
    expect(at(470, 46)).toBe(8);
  });
  it("right of a paragraph's short last line, that line, not the other column", () => {
    expect(at(150, 106)).toBe(5);
  });
  it("in the gutter, the column the drag began in", () => {
    expect(at(224, 46, 1)).toBe(2);
    expect(at(216, 46, 7)).toBe(8);
  });
  it("below a column's end, its last line, though the other column goes on beside it", () => {
    expect(at(100, 122, 1)).toBe(5);
  });
  it("a page with no words has none", () => {
    expect(runAt([], 1, 1, null)).toBe(-1);
  });
});

function page() {
  document.body.innerHTML = `<div id="c"><div class="pdf-page-clip"><div class="pdf-text-layer pdf-text-layer-active"><span>first line</span><span>second line</span></div>
    <button class="pdf-mark" id="under"></button><button class="pdf-mark" id="top"></button></div></div>`;
  const layer = document.querySelector<HTMLElement>(".pdf-text-layer")!;
  const box = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h }) as DOMRect;
  layer.getBoundingClientRect = () => box(0, 0, 400, 400);
  const [a, b] = layer.querySelectorAll("span");
  a!.getBoundingClientRect = () => box(50, 50, 100, 10);
  b!.getBoundingClientRect = () => box(50, 70, 100, 10);
  // Ten pixels a character.
  Range.prototype.getBoundingClientRect = function (this: Range) { return box(50, 0, this.endOffset * 10, 10); };
  for (const m of document.querySelectorAll<HTMLElement>(".pdf-mark")) m.getBoundingClientRect = () => box(50, 50, 100, 10);
  return { container: document.getElementById("c")!, layer };
}

describe("a drag over the page (52.0)", () => {
  let stop = () => {};
  afterEach(() => stop());
  const fire = (target: Element | Window, type: string, x: number, y: number, more: MouseEventInit = {}) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1, detail: 1, ...more }));

  it("from the margin to below the last line selects the lines between, and no more", () => {
    const { container, layer } = page();
    stop = watchWordDrags(() => container);
    fire(layer, "mousedown", 20, 55);
    fire(layer, "mousemove", 110, 300);
    expect(getSelection()!.toString()).toBe("first linesecond");
    fire(window, "mouseup", 110, 300, { buttons: 0 });
    fire(layer, "mousemove", 60, 55);
    expect(getSelection()!.toString()).toBe("first linesecond");
  });

  it("ends at the letter under the pointer on a justified line, and is drawn and kept there (60.0)", () => {
    const { container, layer } = page();
    const at = [0, 400, 800, 1200, 1600, 2000, 8000, 8500, 9000, 9500, 10000];
    const item = { str: "first line", dir: "ltr", transform: [10, 0, 0, 10, 50, 340], width: 100, height: 10, fontName: "f", hasEOL: true, at };
    noteSpans([layer.querySelector("span")!], { items: [item], styles: {}, lang: null }, { width: 400, height: 400, rotation: 0, convertToViewportPoint: (x: number, y: number) => [x, 400 - y] } as never);
    stop = watchWordDrags(() => container);
    fire(layer, "mousedown", 50, 55);
    fire(layer, "mousemove", 70, 55);
    expect(getSelection()!.toString()).toBe("first");
    expect(wordRects(getSelection()!.getRangeAt(0), layer).map((r) => [r.left, r.width])).toEqual([[50, 20]]);
    fire(layer, "mousemove", 139, 55);
    expect(getSelection()!.toString()).toBe("first li");
  });

  it("follows a run set from right to left", () => {
    const { container, layer } = page();
    const [a] = layer.querySelectorAll("span");
    a!.dir = "rtl";
    // It fills from its right edge, 150, ten pixels a character.
    Range.prototype.getBoundingClientRect = function (this: Range) {
      const width = this.endOffset * 10;
      return { left: 150 - width, right: 150, top: 0, bottom: 10, width, height: 10 } as DOMRect;
    };
    stop = watchWordDrags(() => container);
    fire(layer, "mousedown", 149, 55);
    fire(layer, "mousemove", 101, 55);
    expect(getSelection()!.toString()).toBe("first");
    fire(layer, "mousemove", 52, 55);
    expect(getSelection()!.toString()).toBe("first line");
  });

  it("leaves a run turned on its side to the engine, and does not take it for a line's neighbour (Codex on #266)", () => {
    const { container, layer } = page();
    const [a, b] = layer.querySelectorAll("span");
    a!.style.setProperty("--rotate", "-90deg");
    stop = watchWordDrags(() => container);
    expect(fire(a!, "mousedown", 60, 55)).toBe(true);
    expect(fire(layer, "mousedown", 60, 55)).toBe(false);
    expect(getSelection()!.anchorNode).toBe(b!.firstChild);
    // A scan's text a degree off level is still a line.
    a!.style.setProperty("--rotate", "359deg");
    expect(fire(a!, "mousedown", 60, 55)).toBe(false);
  });

  it("leaves a page shown turned, upside down too, to the engine (Codex on #266)", () => {
    const { container, layer } = page();
    stop = watchWordDrags(() => container);
    for (const rotation of ["90", "180", "270"]) {
      layer.dataset.mainRotation = rotation;
      expect(fire(layer, "mousedown", 60, 55)).toBe(true);
    }
    layer.dataset.mainRotation = "0";
    expect(fire(layer, "mousedown", 60, 55)).toBe(false);
  });

  it("scrolls while held past the scroller's edge, and stops with the button or when the engine scrolls (Codex on #266)", () => {
    const { container, layer } = page();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => (frames.length = 0));
    const scrollBy = vi.fn();
    Object.assign(container, { scrollBy });
    container.style.overflowY = "auto";
    for (const [k, v] of Object.entries({ scrollHeight: 900, clientHeight: 200, clientWidth: 400 })) Object.defineProperty(container, k, { value: v });
    container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 200, width: 400, height: 200 }) as DOMRect;
    let now = performance.now();
    const tick = () => frames.splice(0).forEach((f) => f((now += 16)));
    stop = watchWordDrags(() => container);
    fire(layer, "mousedown", 60, 55);
    fire(layer, "mousemove", 60, 120);
    tick();
    expect(scrollBy).not.toHaveBeenCalled();
    fire(layer, "mousemove", 60, 260);
    // Stamped before the press: no time has passed, and it does not scroll back.
    now -= 5_000;
    tick();
    expect(scrollBy.mock.lastCall?.[1] ?? 0).toBe(0);
    now = performance.now() + 1_000;
    tick();
    expect(scrollBy.mock.lastCall![1]).toBeGreaterThan(5);
    // The engine moved it: not twice.
    container.scrollTop = 40;
    scrollBy.mockClear();
    tick();
    tick();
    expect(scrollBy).not.toHaveBeenCalled();
    now += 300;
    tick();
    expect(scrollBy).toHaveBeenCalled();
    fire(window, "mouseup", 60, 260, { buttons: 0 });
    expect(frames).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("a drag begun beside the edge has to go further out before it scrolls", () => {
    expect(edgeSpeed(100, 0, 200, 100)).toBe(0);
    expect(edgeSpeed(195, 0, 200, 100)).toBeGreaterThan(0);
    expect(edgeSpeed(5, 0, 200, 100)).toBeLessThan(0);
    expect(edgeSpeed(193, 0, 200, 192)).toBe(0);
    expect(edgeSpeed(9, 0, 200, 8)).toBe(0);
    expect(edgeSpeed(5000, 0, 200, 100)).toBe(1800);
  });

  it("leaves a double click and a right click to the engine", () => {
    const { container, layer } = page();
    stop = watchWordDrags(() => container);
    expect(fire(layer, "mousedown", 60, 55, { detail: 2 })).toBe(true);
    expect(fire(layer, "mousedown", 60, 55, { button: 2 })).toBe(true);
    expect(fire(layer, "mousedown", 60, 55)).toBe(false);
  });
});

describe("a click on marked words (52.0)", () => {
  const at = (x: number, y: number, detail = 1) => ({ clientX: x, clientY: y, detail });
  it("is the mark's on top, unless it ended a drag, was a double click, or was off the mark", () => {
    const { container } = page();
    getSelection()!.removeAllRanges();
    const top = vi.fn();
    const under = vi.fn();
    document.getElementById("top")!.onclick = top;
    document.getElementById("under")!.onclick = under;
    clickMarkUnder(container, { x: 10, y: 55 }, at(60, 55));
    clickMarkUnder(container, { x: 60, y: 55 }, at(60, 55, 2));
    clickMarkUnder(container, { x: 60, y: 200 }, at(60, 200));
    expect(top).not.toHaveBeenCalled();
    clickMarkUnder(container, { x: 60, y: 55 }, at(61, 55));
    expect(top).toHaveBeenCalledOnce();
    expect(under).not.toHaveBeenCalled();
  });
});
