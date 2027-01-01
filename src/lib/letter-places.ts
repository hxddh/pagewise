/**
 * Where a run's letters are (60.0). pdf.js's text layer spreads a run's letters evenly over its width, and in a
 * justified line a word lay up to 9 px beside itself. The layer stays as pdf.js makes it, so what is selected and
 * copied is too; what is DRAWN for it is placed here, by the places the worker notes on each item (`at`, see
 * scripts/pdf-worker.mjs). Without them (`vite dev`, a page read from its picture) the layer's own spread stands.
 */
import type { PageViewport } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextContent, TextItem } from "pdfjs-dist/types/src/display/api";
import type { PdfRect } from "./types";

/** `at[i]`: how far along the run character `i` begins, in ten-thousandths; one more for its end. */
export type PlacedItem = TextItem & { at?: readonly number[] };

/** A run's box in the page's own space, or that of its part `from`..`to` (0 to 1), and turned so that its line runs to the right and the next is below. */
export function runBox(item: TextItem, vertical: boolean, from = 0, to = 1): { rect: PdfRect; upright: PdfRect; turn: number } {
  const [a, b, c, d, x, y] = item.transform as [number, number, number, number, number, number];
  const along = Math.hypot(a, b) || 1;
  const size = Math.hypot(c, d) || along;
  const [dx, dy] = [a / along, b / along];
  // Upwards: square to the line, which an italic made by slanting the letters does not lean with.
  const up = a * d - b * c < 0 ? -1 : 1;
  const [ux, uy] = vertical && (c || d) ? [c / size, d / size] : [-dy * up, dx * up];
  // Its corners: a horizontal run stands on its origin, a vertical one hangs from it, half to each side.
  const [left, right, low, high] = vertical ? [-size / 2, size / 2, -item.height * to, -item.height * from] : [item.width * from, item.width * to, 0, size];
  const corners = [
    [left, low],
    [right, low],
    [right, high],
    [left, high],
  ].map(([s, t]) => [x + s! * dx + t! * ux, y + s! * dy + t! * uy] as const);
  const box = (points: ReadonlyArray<readonly [number, number]>): PdfRect => {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
    return { x: x0, y: y0, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0 };
  };
  // Quarter turns: which way the line runs, a vertical one downwards.
  const [rx, ry] = vertical ? [-ux, -uy] : [dx, dy];
  const turn = ((Math.round(Math.atan2(ry, rx) / (Math.PI / 2)) % 4) + 4) % 4;
  const turned = corners.map(([px, py]) => [[px, py], [py, -px], [-px, -py], [-py, px]][turn] as [number, number]);
  return { rect: box(corners), upright: box(turned), turn };
}

/** The box of characters `first` up to `end` of an item; null when its letters' places are not known. */
function partBox(item: PlacedItem, vertical: boolean, first: number, end: number): PdfRect | null {
  const { at, str } = item;
  if (at?.length !== str.length + 1) return null;
  const [from, to] = [at[first]! / 1e4, at[end]! / 1e4];
  return runBox(item, vertical, Math.min(from, to), Math.max(from, to)).rect;
}

const isVertical = (content: TextContent, item: TextItem) => content.styles[item.fontName]?.vertical === true;
const itemsOf = (content: TextContent) => content.items.filter((i): i is PlacedItem => "str" in i);

/** What a laid-out span shows, and the page it is on. */
const spans = new WeakMap<Element, { item: PlacedItem; vertical: boolean; viewport: PageViewport }>();

/** pdf.js makes a span for each item, in their order. */
export function noteSpans(divs: readonly HTMLElement[], content: TextContent, viewport: PageViewport): void {
  const items = itemsOf(content);
  divs.forEach((div, i) => items[i]?.at && spans.set(div, { item: items[i], vertical: isVertical(content, items[i]), viewport }));
}

/** More than this off level or upright, and the page's axes are not the line's. */
const LEVEL = 0.1;

/** Where the letters of a range within one span are on the screen: its height is the browser's, its ends the letters'. Null when only the browser knows. */
export function lettersBox(range: Range): DOMRect | null {
  const node = range.startContainer;
  const span = node.parentElement;
  const known = span && spans.get(span);
  const page = known && span.closest(".pdf-text-layer")?.getBoundingClientRect();
  if (!page || range.endContainer !== node || node.nodeValue !== known.item.str) return null;
  const { item, vertical, viewport } = known;
  const rect = partBox(item, vertical, range.startOffset, range.endOffset);
  const [a, b, c, d] = item.transform as number[];
  const [p, q] = vertical ? [c!, d!] : [a!, b!];
  if (!rect || Math.min(Math.abs(p), Math.abs(q)) > LEVEL * Math.max(Math.abs(p), Math.abs(q))) return null;
  const [x0, y0] = viewport.convertToViewportPoint(rect.x, rect.y) as [number, number];
  const [x1, y1] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y + rect.height) as [number, number];
  const even = range.getBoundingClientRect();
  const across = Math.abs(p) > Math.abs(q) === (viewport.rotation % 180 === 0);
  return across
    ? new DOMRect(page.left + (Math.min(x0, x1) / viewport.width) * page.width, even.top, (Math.abs(x1 - x0) / viewport.width) * page.width, even.height)
    : new DOMRect(even.left, page.top + (Math.min(y0, y1) / viewport.height) * page.height, even.width, (Math.abs(y1 - y0) / viewport.height) * page.height);
}

/** A page's items as its text layer has them, each with its text and the box of a part of it in the page's own space. */
export const placedItems = (content: TextContent) =>
  itemsOf(content).map((item) => [(first: number, end: number) => partBox(item, isVertical(content, item), first, end), item.str] as const);
